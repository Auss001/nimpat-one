import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { DivisionCode, ListingStatus, Payment, PayableState, PaymentPurpose, PaymentStatus, Prisma, RecordVerification, ReservationStatus, UnitReadiness } from '@prisma/client';
import { AppConfig } from '../../config/app-config.service';
import { pageArgs, paginate } from '../../common/dto/pagination.dto';
import { isExclusionViolation } from '../../common/filters/prisma-exception.filter';
import { addMinutes, formatDateOnly, nightsBetween, parseDateOnly, todayInZone } from '../../common/utils/dates';
import { formatNgn, multiplyMinor } from '../../common/utils/money';
import { businessNumber, withUniqueRetry } from '../../common/utils/references';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AuthUser } from '../access/auth-user';
import { P } from '../access/permissions';
import { AuditService } from '../audit/audit.service';
import { DivisionsService } from '../divisions/divisions.service';
import { NotificationsService, NotifyInput } from '../notifications/notifications.service';
import { PayableContext, PayableHandler, PayableRegistry } from '../payments/payable.registry';
import { PaymentSummary } from '../payments/payment-ledger.service';
import { PaymentPolicyService } from '../payments/payment-policy.service';
import {
  AdminReservationQueryDto,
  CreateBlackoutDto,
  CreatePropertyDto,
  CreateReservationDto,
  CreateRoomDto,
  CreateUnitDto,
  PropertyQueryDto,
  ReservationQueryDto,
  UpdatePropertyDto,
  UpdateRoomDto,
  UpdateUnitDto,
} from './apartments.dto';

/** Reservation states that occupy the calendar (mirrors the DB exclusion constraint). */
const BLOCKING: ReservationStatus[] = [ReservationStatus.HOLD, ReservationStatus.CONFIRMED, ReservationStatus.CHECKED_IN];
const MAX_ADVANCE_DAYS = 540;
/** What customers may see and book. */
const SELLABLE_UNIT = { status: ListingStatus.ACTIVE, verification: RecordVerification.VERIFIED, readiness: UnitReadiness.READY };
const SELLABLE_ROOM = { status: ListingStatus.ACTIVE, readiness: UnitReadiness.READY };

const STAFF_TRANSITIONS: Partial<Record<ReservationStatus, ReservationStatus[]>> = {
  HOLD: [ReservationStatus.CONFIRMED, ReservationStatus.CANCELLED], // CONFIRMED: staff approval policy
  CONFIRMED: [ReservationStatus.CHECKED_IN, ReservationStatus.CANCELLED],
  CHECKED_IN: [ReservationStatus.COMPLETED],
};

export interface StayQuote {
  unitId: string;
  roomId: string | null;
  checkIn: string;
  checkOut: string;
  nights: number;
  nightlyRateMinor: bigint;
  accommodationMinor: bigint;
  cleaningFeeMinor: bigint;
  cautionDepositMinor: bigint;
  totalMinor: bigint;
  currency: 'NGN';
}

/**
 * Luxury Apartments booking engine.
 *
 *  HOLD (15 min, awaiting payment) → CONFIRMED (payment verified)
 *      → CHECKED_IN → COMPLETED;  HOLD/CONFIRMED → CANCELLED;  HOLD → EXPIRED
 *
 * A stay books either a whole unit or one of its rooms. Double booking is
 * impossible: a PostgreSQL exclusion constraint rejects overlapping
 * [checkIn, checkOut) ranges among HOLD/CONFIRMED/CHECKED_IN reservations,
 * regardless of concurrency. A whole unit conflicts with every room in it;
 * different rooms never conflict with each other.
 */
@Injectable()
export class ApartmentsService implements OnModuleInit, PayableHandler {
  readonly purpose = PaymentPurpose.APARTMENT_RESERVATION;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfig,
    private readonly divisions: DivisionsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly payables: PayableRegistry,
    private readonly policies: PaymentPolicyService,
  ) {}

  onModuleInit(): void {
    this.payables.register(this);
  }

  // ---------------------------------------------------------------------------
  // Discovery
  // ---------------------------------------------------------------------------

  async listProperties(q: PropertyQueryDto) {
    const where: Prisma.PropertyWhereInput = {
      status: ListingStatus.ACTIVE,
      city: q.city ? { equals: q.city, mode: 'insensitive' } : undefined,
      location: q.location ? { equals: q.location, mode: 'insensitive' } : undefined,
      units: { some: { ...SELLABLE_UNIT, OR: q.guests ? [{ maxGuests: { gte: q.guests } }, { rooms: { some: { ...SELLABLE_ROOM, maxGuests: { gte: q.guests } } } }] : undefined } },
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.property.findMany({
        where,
        orderBy: { name: 'asc' },
        ...pageArgs(q),
        include: {
          // Property-level photo first; otherwise the first photo of any unit.
          images: { orderBy: [{ unitId: { sort: 'asc', nulls: 'first' } }, { sortOrder: 'asc' }], take: 1 },
          units: {
            where: SELLABLE_UNIT,
            select: { id: true, nightlyRateMinor: true, maxGuests: true, bedrooms: true, rooms: { where: SELLABLE_ROOM, select: { id: true, unitId: true, slot: true, nightlyRateMinor: true, maxGuests: true } } },
          },
        },
      }),
      this.prisma.property.count({ where }),
    ]);

    let availableUnitIds: Set<string> | null = null;
    let availableRoomIds: Set<string> | null = null;
    if (q.checkIn && q.checkOut) {
      const { checkIn, checkOut } = this.parseStay(q.checkIn, q.checkOut);
      availableUnitIds = await this.availableUnits(rows.flatMap((p) => p.units.map((u) => u.id)), checkIn, checkOut);
      availableRoomIds = await this.availableRooms(rows.flatMap((p) => p.units.flatMap((u) => u.rooms)), checkIn, checkOut);
    }
    return paginate(
      rows.map((p) => {
        const units = p.units.filter((u) => (!q.guests || u.maxGuests >= q.guests) && (!availableUnitIds || availableUnitIds.has(u.id)));
        const rooms = p.units.flatMap((u) => u.rooms).filter((r) => (!q.guests || r.maxGuests >= q.guests) && (!availableRoomIds || availableRoomIds.has(r.id)));
        return {
          id: p.id, name: p.name, slug: p.slug, location: p.location, city: p.city, state: p.state, amenities: p.amenities,
          image: p.images[0]?.url ?? null,
          unitCount: p.units.length,
          availableUnitCount: availableUnitIds ? units.length : null,
          availableRoomCount: availableRoomIds ? rooms.length : null,
          roomFromMinor: rooms.length ? rooms.reduce((m, r) => (r.nightlyRateMinor < m ? r.nightlyRateMinor : m), rooms[0].nightlyRateMinor) : null,
          nightlyFromMinor: units.length ? units.reduce((m, u) => (u.nightlyRateMinor < m ? u.nightlyRateMinor : m), units[0].nightlyRateMinor) : null,
        };
      }),
      total,
      q,
    );
  }

  async getProperty(slug: string) {
    const property = await this.prisma.property.findFirst({
      where: { slug, status: ListingStatus.ACTIVE },
      include: {
        images: { orderBy: { sortOrder: 'asc' } },
        units: { where: SELLABLE_UNIT, orderBy: { nightlyRateMinor: 'asc' }, include: { images: { orderBy: { sortOrder: 'asc' } }, rooms: { where: SELLABLE_ROOM, orderBy: { slot: 'asc' } } } },
      },
    });
    if (!property) throw new NotFoundException('Property not found');
    // Readiness notes are for staff only.
    return {
      ...property,
      units: property.units.map(({ readinessNote: _u, rooms, ...unit }) => ({ ...unit, rooms: rooms.map(({ readinessNote: _r, ...room }) => room) })),
    };
  }

  /** Booked/blocked date ranges for a unit, for calendar rendering. */
  async calendar(unitId: string, fromStr: string, toStr: string, roomId?: string) {
    const from = parseDateOnly(fromStr, 'from');
    const to = parseDateOnly(toStr, 'to');
    if (to <= from || nightsBetween(from, to) > 400) throw new BadRequestException('Range must be 1–400 days');
    const unit = await this.activeUnit(unitId);
    const room = roomId ? await this.activeRoom(unit.id, roomId) : null;
    await this.expireHolds({ unitId });
    const [reservations, blackouts] = await Promise.all([
      this.prisma.reservation.findMany({
        where: { unitId, status: { in: BLOCKING }, checkIn: { lt: to }, checkOut: { gt: from }, OR: room ? [{ roomSlot: null }, { roomSlot: room.slot }] : undefined },
        select: { checkIn: true, checkOut: true },
        orderBy: { checkIn: 'asc' },
      }),
      this.prisma.unitBlackout.findMany({ where: { unitId, startDate: { lt: to }, endDate: { gt: from } }, select: { startDate: true, endDate: true } }),
    ]);
    return {
      unitId,
      roomId: room?.id ?? null,
      from: fromStr,
      to: toStr,
      unavailable: [
        ...reservations.map((r) => ({ start: formatDateOnly(r.checkIn), end: formatDateOnly(r.checkOut), type: 'booked' })),
        ...blackouts.map((b) => ({ start: formatDateOnly(b.startDate), end: formatDateOnly(b.endDate), type: 'blocked' })),
      ].sort((a, b) => a.start.localeCompare(b.start)),
    };
  }

  /** Server-side price for a stay plus availability. */
  async quote(unitId: string, checkInStr: string, checkOutStr: string, guests?: number, roomId?: string) {
    const unit = await this.activeUnit(unitId);
    const room = roomId ? await this.activeRoom(unit.id, roomId) : null;
    const { checkIn, checkOut, nights } = this.parseStay(checkInStr, checkOutStr);
    this.assertStayRules({ minNights: unit.minNights, maxNights: unit.maxNights, maxGuests: room?.maxGuests ?? unit.maxGuests }, nights, guests);
    await this.expireHolds({ unitId });
    const available = room
      ? (await this.availableRooms([room], checkIn, checkOut)).has(room.id)
      : (await this.availableUnits([unitId], checkIn, checkOut)).has(unitId);
    return { ...this.price(unit, room, checkIn, checkOut, nights), available };
  }

  // ---------------------------------------------------------------------------
  // Reservations (customer)
  // ---------------------------------------------------------------------------

  async createReservation(user: AuthUser, dto: CreateReservationDto, idempotencyKey?: string) {
    if (idempotencyKey) {
      const prior = await this.prisma.reservation.findUnique({ where: { userId_idempotencyKey: { userId: user.id, idempotencyKey } } });
      if (prior) return this.getForCustomer(user, prior.id);
    }
    const unit = await this.activeUnit(dto.unitId);
    // Several rooms booked together are held as one booking: the first room leads and carries the payment.
    const roomIds = dto.roomIds?.length ? dto.roomIds : dto.roomId ? [dto.roomId] : [];
    const rooms = await Promise.all(roomIds.map((id) => this.activeRoom(unit.id, id)));
    const { checkIn, checkOut, nights } = this.parseStay(dto.checkIn, dto.checkOut);
    const sleeps = rooms.length ? rooms.reduce((n, r) => n + r.maxGuests, 0) : unit.maxGuests;
    this.assertStayRules({ minNights: unit.minNights, maxNights: unit.maxNights, maxGuests: sleeps }, nights, dto.guests);
    const guests = dto.guests ?? sleeps;

    const blackout = await this.prisma.unitBlackout.findFirst({ where: { unitId: unit.id, startDate: { lt: checkOut }, endDate: { gt: checkIn } } });
    if (blackout) throw new ConflictException('The apartment is unavailable for some of these dates');

    // Free up expired holds on this unit so they do not block the new booking.
    await this.expireHolds({ unitId: unit.id });

    const policy = await this.policies.get(unit.property.divisionId, PaymentPurpose.APARTMENT_RESERVATION);
    const holdExpiresAt = addMinutes(new Date(), this.config.get('APARTMENT_HOLD_TTL_MINUTES'));
    const stays = (rooms.length ? rooms : [null]).map((room) => ({ room, quote: this.price(unit, room, checkIn, checkOut, nights) }));
    const data = (s: (typeof stays)[number], i: number, groupLeadId?: string): Prisma.ReservationUncheckedCreateInput => ({
      reservationNumber: businessNumber(DivisionCode.LUXURY_APARTMENTS),
      unitId: unit.id,
      roomId: s.room?.id,
      roomSlot: s.room?.slot,
      groupLeadId,
      userId: user.id,
      checkIn,
      checkOut,
      nights,
      guests: stays.length === 1 ? guests : Math.max(1, Math.min(s.room?.maxGuests ?? guests, Math.ceil(guests / stays.length))),
      status: ReservationStatus.HOLD,
      holdExpiresAt,
      nightlyRateMinor: s.quote.nightlyRateMinor,
      accommodationMinor: s.quote.accommodationMinor,
      cleaningFeeMinor: s.quote.cleaningFeeMinor,
      cautionDepositMinor: s.quote.cautionDepositMinor,
      totalMinor: s.quote.totalMinor,
      depositRequiredMinor: this.policies.depositFor(policy, s.quote.totalMinor),
      guestNote: i === 0 ? dto.guestNote : undefined,
      idempotencyKey: i === 0 ? idempotencyKey : undefined,
    });
    try {
      // All or nothing: if any room was just taken, none of them is held.
      const reservation = await withUniqueRetry(() =>
        this.prisma.$transaction(async (tx) => {
          const lead = await tx.reservation.create({ data: data(stays[0], 0) });
          for (let i = 1; i < stays.length; i++) await tx.reservation.create({ data: data(stays[i], i, lead.id) });
          return lead;
        }),
      );
      const totalMinor = stays.reduce((n, s) => n + s.quote.totalMinor, 0n);
      await this.audit.record({
        actorId: user.id, action: 'reservation.hold', entityType: 'reservation', entityId: reservation.id,
        divisionId: unit.property.divisionId, changes: { checkIn: dto.checkIn, checkOut: dto.checkOut, roomIds: roomIds.length ? roomIds : undefined, totalMinor },
      });
      return this.getForCustomer(user, reservation.id);
    } catch (e) {
      if (isExclusionViolation(e)) throw new ConflictException('Sorry — these dates were just booked. Please choose different dates.');
      throw e;
    }
  }

  async listForCustomer(user: AuthUser, q: ReservationQueryDto) {
    // Rooms booked together show once, under the lead room.
    const where: Prisma.ReservationWhereInput = { userId: user.id, status: q.status, groupLeadId: null, deletedAt: null };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.reservation.findMany({ where, orderBy: { checkIn: 'desc' }, ...pageArgs(q), include: reservationInclude }),
      this.prisma.reservation.count({ where }),
    ]);
    return paginate(rows, total, q);
  }

  async getForCustomer(user: AuthUser, id: string) {
    const r = await this.prisma.reservation.findFirst({ where: { id, userId: user.id }, include: { ...reservationInclude, payments: paymentSelect } });
    if (!r) throw new NotFoundException('Reservation not found');
    return r;
  }

  async cancelByCustomer(user: AuthUser, id: string, reason?: string) {
    const found = await this.prisma.reservation.findFirst({ where: { id, userId: user.id } });
    if (!found) throw new NotFoundException('Reservation not found');
    // Rooms booked together are cancelled together, through the lead room.
    const r = await this.prisma.reservation.findFirstOrThrow({ where: { id: found.groupLeadId ?? found.id }, include: { companions: true } });
    if (r.status === ReservationStatus.HOLD && r.amountPaidMinor > 0n) {
      throw new BadRequestException('A payment has been received for this hold. Please contact Nimpat Luxury Apartments to cancel.');
    }
    if (r.status === ReservationStatus.HOLD) {
      await this.transition(r.id, ReservationStatus.HOLD, ReservationStatus.CANCELLED, user.id, reason ?? 'Cancelled by guest');
      for (const c of r.companions) await this.transition(c.id, ReservationStatus.HOLD, ReservationStatus.CANCELLED, user.id, reason ?? 'Cancelled by guest');
      return this.getForCustomer(user, r.id);
    }
    if (r.status === ReservationStatus.CONFIRMED) {
      // Paid stays need the refund policy applied by staff (not yet automated).
      throw new BadRequestException('This reservation is paid. Please contact Nimpat Luxury Apartments to cancel and arrange any refund.');
    }
    throw new BadRequestException(`A ${r.status.toLowerCase()} reservation cannot be cancelled`);
  }

  // ---------------------------------------------------------------------------
  // Admin
  // ---------------------------------------------------------------------------

  async adminListReservations(user: AuthUser, q: AdminReservationQueryDto) {
    const division = await this.divisions.byCode(DivisionCode.LUXURY_APARTMENTS);
    user.assertCan(P.bookingsRead, division.id);
    const where: Prisma.ReservationWhereInput = {
      deletedAt: null,
      status: q.status,
      unitId: q.unitId,
      unit: q.propertyId ? { propertyId: q.propertyId } : undefined,
      checkOut: q.from ? { gt: parseDateOnly(q.from, 'from') } : undefined,
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.reservation.findMany({
        where,
        orderBy: { checkIn: 'asc' },
        ...pageArgs(q),
        include: { ...reservationInclude, user: { select: { id: true, email: true, isGuest: true, contactEmail: true, contactPhone: true, phone: true, customerProfile: { select: { firstName: true, lastName: true } } } } },
      }),
      this.prisma.reservation.count({ where }),
    ]);
    return paginate(rows, total, q);
  }

  async adminUpdateReservation(user: AuthUser, id: string, to: ReservationStatus, note?: string) {
    const division = await this.divisions.byCode(DivisionCode.LUXURY_APARTMENTS);
    user.assertCan(P.bookingsManage, division.id);
    const r = await this.prisma.reservation.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Reservation not found');
    if (!STAFF_TRANSITIONS[r.status]?.includes(to)) throw new BadRequestException(`Cannot change a reservation from ${r.status} to ${to}`);
    if (to === ReservationStatus.CHECKED_IN && r.checkIn > todayInZone(this.config.get('BUSINESS_TIMEZONE'))) {
      throw new BadRequestException('Guests cannot check in before the arrival date');
    }
    if (r.status === ReservationStatus.HOLD && to === ReservationStatus.CONFIRMED) {
      const policy = await this.policies.get(division.id, PaymentPurpose.APARTMENT_RESERVATION);
      if (policy.confirmationRule !== 'STAFF_APPROVAL') throw new BadRequestException('Reservations are confirmed automatically by verified payment under the current policy');
      if (r.amountPaidMinor < r.depositRequiredMinor || r.amountPaidMinor === 0n && r.depositRequiredMinor > 0n) {
        throw new BadRequestException('The required deposit has not been verified yet');
      }
      await this.prisma.reservation.update({ where: { id }, data: { holdExpiresAt: null, confirmedAt: new Date() } });
    }
    await this.transition(id, r.status, to, user.id, note);
    await this.notifications.notify({
      userId: r.userId,
      type: `reservation.${to.toLowerCase()}`,
      title: `Reservation ${r.reservationNumber}: ${to.replace('_', ' ').toLowerCase()}`,
      body:
        to === ReservationStatus.CANCELLED
          ? `Your reservation ${r.reservationNumber} has been cancelled.${r.status === 'CONFIRMED' ? ' Any refund due will be processed to your original payment method.' : ''}`
          : `Your reservation ${r.reservationNumber} is now ${to.replace('_', ' ').toLowerCase()}.`,
      data: { reservationId: id },
      email: true,
    });
    return this.prisma.reservation.findUniqueOrThrow({ where: { id }, include: reservationInclude });
  }

  async adminListProperties(user: AuthUser) {
    const division = await this.divisions.byCode(DivisionCode.LUXURY_APARTMENTS);
    user.assertCan(P.listingsManage, division.id);
    const properties = await this.prisma.property.findMany({ where: { deletedAt: null }, orderBy: { name: 'asc' }, include: { units: { where: { deletedAt: null }, orderBy: { code: 'asc' }, include: { rooms: { where: { deletedAt: null }, orderBy: { slot: 'asc' } } } }, images: true } });
    // "In the app": the same rules customers' lists use (SELLABLE_UNIT, SELLABLE_ROOM), shown beside each flat and room.
    const notReady = (r: UnitReadiness) => `Not ready (${r.toLowerCase().replace('_', ' ')})`;
    const off = (s: ListingStatus) => (s === ListingStatus.DRAFT ? 'Draft' : s === ListingStatus.ARCHIVED ? 'Archived' : 'Switched off');
    return properties.map((p) => ({
      ...p,
      units: p.units.map((u) => {
        const unitWhy = p.status !== ListingStatus.ACTIVE ? `Building ${off(p.status).toLowerCase()}`
          : u.status !== ListingStatus.ACTIVE ? off(u.status)
          : u.verification !== RecordVerification.VERIFIED ? 'Not confirmed'
          : u.readiness !== UnitReadiness.READY ? notReady(u.readiness)
          : null;
        return {
          ...u,
          inApp: { live: !unitWhy, why: unitWhy },
          rooms: u.rooms.map((r) => {
            const roomWhy = unitWhy ? 'Flat hidden'
              : r.status !== ListingStatus.ACTIVE ? off(r.status)
              : r.readiness !== UnitReadiness.READY ? notReady(r.readiness)
              : null;
            return { ...r, inApp: { live: !roomWhy, why: roomWhy } };
          }),
        };
      }),
    }));
  }

  async createProperty(user: AuthUser, dto: CreatePropertyDto) {
    const division = await this.divisions.byCode(DivisionCode.LUXURY_APARTMENTS);
    user.assertCan(P.listingsManage, division.id);
    const p = await this.prisma.property.create({ data: { ...dto, divisionId: division.id } });
    await this.audit.record({ actorId: user.id, action: 'property.create', entityType: 'property', entityId: p.id, divisionId: division.id, changes: { ...dto } });
    return p;
  }

  async updateProperty(user: AuthUser, id: string, dto: UpdatePropertyDto) {
    const p = await this.prisma.property.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Property not found');
    user.assertCan(P.listingsManage, p.divisionId);
    const updated = await this.prisma.property.update({ where: { id }, data: dto });
    await this.audit.record({ actorId: user.id, action: 'property.update', entityType: 'property', entityId: id, divisionId: p.divisionId, changes: { ...dto } });
    return updated;
  }

  async createUnit(user: AuthUser, propertyId: string, dto: CreateUnitDto) {
    const p = await this.prisma.property.findUnique({ where: { id: propertyId } });
    if (!p) throw new NotFoundException('Property not found');
    user.assertCan(P.listingsManage, p.divisionId);
    const unit = await this.prisma.apartmentUnit.create({ data: { ...this.unitMoney(dto), propertyId } as Prisma.ApartmentUnitUncheckedCreateInput });
    await this.audit.record({ actorId: user.id, action: 'unit.create', entityType: 'apartment_unit', entityId: unit.id, divisionId: p.divisionId, changes: { ...dto } });
    return unit;
  }

  async updateUnit(user: AuthUser, unitId: string, dto: UpdateUnitDto) {
    const unit = await this.prisma.apartmentUnit.findUnique({ where: { id: unitId }, include: { property: true } });
    if (!unit) throw new NotFoundException('Unit not found');
    user.assertCan(P.listingsManage, unit.property.divisionId);
    const updated = await this.prisma.apartmentUnit.update({ where: { id: unitId }, data: this.unitMoney(dto) as Prisma.ApartmentUnitUpdateInput });
    await this.audit.record({
      actorId: user.id, action: 'unit.update', entityType: 'apartment_unit', entityId: unitId, divisionId: unit.property.divisionId,
      changes: { before: { nightlyRateMinor: unit.nightlyRateMinor, status: unit.status, readiness: unit.readiness }, after: { ...dto } },
    });
    return updated;
  }

  async createRoom(user: AuthUser, unitId: string, dto: CreateRoomDto) {
    const unit = await this.prisma.apartmentUnit.findUnique({ where: { id: unitId }, include: { property: true } });
    if (!unit) throw new NotFoundException('Unit not found');
    user.assertCan(P.listingsManage, unit.property.divisionId);
    const last = await this.prisma.apartmentRoom.aggregate({ where: { unitId }, _max: { slot: true } });
    const room = await this.prisma.apartmentRoom.create({ data: { ...this.unitMoney(dto), unitId, slot: (last._max.slot ?? 0) + 1 } as Prisma.ApartmentRoomUncheckedCreateInput });
    await this.audit.record({ actorId: user.id, action: 'room.create', entityType: 'apartment_room', entityId: room.id, divisionId: unit.property.divisionId, changes: { ...dto } });
    return room;
  }

  async updateRoom(user: AuthUser, roomId: string, dto: UpdateRoomDto) {
    const room = await this.prisma.apartmentRoom.findUnique({ where: { id: roomId }, include: { unit: { include: { property: true } } } });
    if (!room) throw new NotFoundException('Room not found');
    const divisionId = room.unit.property.divisionId;
    user.assertCan(P.listingsManage, divisionId);
    const updated = await this.prisma.apartmentRoom.update({ where: { id: roomId }, data: this.unitMoney(dto) as Prisma.ApartmentRoomUpdateInput });
    await this.audit.record({
      actorId: user.id, action: 'room.update', entityType: 'apartment_room', entityId: roomId, divisionId,
      changes: { before: { nightlyRateMinor: room.nightlyRateMinor, status: room.status, readiness: room.readiness }, after: { ...dto } },
    });
    return updated;
  }

  async addBlackout(user: AuthUser, unitId: string, dto: CreateBlackoutDto) {
    const unit = await this.prisma.apartmentUnit.findUnique({ where: { id: unitId }, include: { property: true } });
    if (!unit) throw new NotFoundException('Unit not found');
    user.assertCan(P.listingsManage, unit.property.divisionId);
    const start = parseDateOnly(dto.startDate, 'startDate');
    const end = parseDateOnly(dto.endDate, 'endDate');
    if (end <= start) throw new BadRequestException('endDate must be after startDate');
    const clash = await this.prisma.reservation.count({
      where: { unitId, status: { in: [ReservationStatus.CONFIRMED, ReservationStatus.CHECKED_IN] }, checkIn: { lt: end }, checkOut: { gt: start } },
    });
    if (clash) throw new ConflictException('There are confirmed reservations in this period');
    const b = await this.prisma.unitBlackout.create({ data: { unitId, startDate: start, endDate: end, reason: dto.reason, createdById: user.id } });
    await this.audit.record({ actorId: user.id, action: 'unit.blackout', entityType: 'apartment_unit', entityId: unitId, divisionId: unit.property.divisionId, changes: { ...dto } });
    return b;
  }

  // ---------------------------------------------------------------------------
  // Jobs & payments
  // ---------------------------------------------------------------------------

  /** Expires holds whose payment window passed (frees the dates). */
  async expireHolds(filter: { unitId?: string } = {}): Promise<number> {
    const stale = await this.prisma.reservation.findMany({
      where: { ...filter, status: ReservationStatus.HOLD, holdExpiresAt: { lt: new Date() } },
      select: { id: true, groupLeadId: true },
      take: 500,
    });
    let count = 0;
    for (const r of stale) {
      // A room booked with others is paid through its lead room.
      const busy = await this.prisma.payment.count({ where: { reservationId: r.groupLeadId ?? r.id, status: { in: [PaymentStatus.SUCCESS, PaymentStatus.AWAITING_VERIFICATION] } } });
      if (busy) continue;
      if (await this.transition(r.id, ReservationStatus.HOLD, ReservationStatus.EXPIRED, null, 'Hold expired without payment')) count++;
    }
    return count;
  }

  async resolve(reservationId: string, user: AuthUser): Promise<PayableContext> {
    const r = await this.prisma.reservation.findFirst({ where: { id: reservationId, userId: user.id }, include: payableInclude });
    if (!r) throw new NotFoundException('Reservation not found');
    return this.context(r);
  }

  async load(db: Tx | PrismaService, reservationId: string): Promise<PayableContext> {
    const r = await db.reservation.findUnique({ where: { id: reservationId }, include: payableInclude });
    if (!r) throw new NotFoundException('Reservation not found');
    return this.context(r);
  }

  /** A lead room is paid for together with the rooms booked alongside it. */
  private context(r: Prisma.ReservationGetPayload<{ include: typeof payableInclude }>): PayableContext {
    let acceptsPayments = true;
    let closedReason: string | undefined;
    if (r.groupLeadId) {
      acceptsPayments = false;
      closedReason = 'This room is paid for together with the rest of its booking.';
    } else if (r.status === ReservationStatus.HOLD && r.holdExpiresAt && r.holdExpiresAt < new Date() && r.amountPaidMinor === 0n) {
      acceptsPayments = false;
      closedReason = 'Your hold has expired. Please make a new reservation.';
    } else if (r.status === ReservationStatus.CANCELLED || r.status === ReservationStatus.EXPIRED || r.status === ReservationStatus.COMPLETED) {
      acceptsPayments = false;
      closedReason = `Reservation is ${r.status.toLowerCase()}`;
    }
    const group = [r, ...r.companions.filter((c) => c.status !== ReservationStatus.CANCELLED)];
    const rooms = group.map((x) => x.room?.name).filter(Boolean).join(', ');
    return {
      totalDueMinor: group.reduce((n, x) => n + x.totalMinor, 0n),
      depositRequiredMinor: group.reduce((n, x) => n + x.depositRequiredMinor, 0n),
      currency: r.currency,
      divisionId: r.unit.property.divisionId,
      userId: r.userId,
      label: r.reservationNumber,
      description: `Reservation ${r.reservationNumber} — ${r.unit.property.name}${rooms ? `, ${rooms}` : ''}, ${r.nights} night(s)`,
      payBy: r.status === ReservationStatus.HOLD ? r.holdExpiresAt : null,
      acceptsPayments,
      closedReason,
    };
  }

  /** Keep the dates held while a bank transfer is waiting for verification. */
  async onBankTransferStarted(tx: Tx, reservationId: string, payBy: Date): Promise<void> {
    await tx.reservation.updateMany({ where: { OR: [{ id: reservationId }, { groupLeadId: reservationId }], status: ReservationStatus.HOLD, AND: [{ OR: [{ holdExpiresAt: null }, { holdExpiresAt: { lt: payBy } }] }] }, data: { holdExpiresAt: payBy } });
  }

  /**
   * Confirms a hold only when the department's rule is met by VERIFIED money:
   * FULL_PAYMENT → paid in full; DEPOSIT_VERIFIED → verified deposit;
   * STAFF_APPROVAL → never automatically (staff confirm in the dashboard).
   */
  async onPaymentStateChanged(tx: Tx, reservationId: string, summary: PaymentSummary, trigger: Payment): Promise<NotifyInput[]> {
    const r = await tx.reservation.findUniqueOrThrow({ where: { id: reservationId }, include: { room: true, unit: { include: { property: true } }, companions: { select: { id: true } } } });
    if (trigger.status !== PaymentStatus.SUCCESS) return [];
    // Rooms booked with this one follow its payment state.
    const companionIds = r.companions.map((c) => c.id);
    if (companionIds.length) {
      const state = summary.paidMinor >= summary.totalDueMinor ? PayableState.PAID : summary.paidMinor > 0n ? PayableState.PARTIALLY_PAID : undefined;
      if (state) await tx.reservation.updateMany({ where: { id: { in: companionIds } }, data: { paymentStatus: state } });
    }
    const policy = await this.policies.get(r.unit.property.divisionId, PaymentPurpose.APARTMENT_RESERVATION, tx);
    const received: NotifyInput = {
      userId: r.userId,
      type: 'reservation.payment_received',
      title: `Payment received for ${r.reservationNumber}`,
      body: `We confirmed ${formatNgn(trigger.amountMinor)}. Outstanding balance: ${formatNgn(summary.outstandingMinor)}.`,
      data: { reservationId: r.id },
    };
    if (r.status === ReservationStatus.CONFIRMED || r.status === ReservationStatus.CHECKED_IN || r.status === ReservationStatus.COMPLETED) return [received];
    if (!this.policies.confirmationMet(policy, summary)) {
      // Keep the hold while a partial/deposit payment is in hand.
      if (r.status === ReservationStatus.HOLD) await tx.reservation.updateMany({ where: { id: { in: [r.id, ...companionIds] }, status: ReservationStatus.HOLD }, data: { holdExpiresAt: null } });
      return [received];
    }

    if (r.status === ReservationStatus.HOLD || r.status === ReservationStatus.EXPIRED || r.status === ReservationStatus.CANCELLED) {
      // Late payments re-enter the calendar; the exclusion constraint rejects them if the dates were re-booked.
      await tx.$executeRaw`SAVEPOINT confirm_stay`;
      try {
        await tx.reservation.update({
          where: { id: r.id },
          data: { status: ReservationStatus.CONFIRMED, confirmedAt: new Date(), holdExpiresAt: null, cancelledAt: null },
        });
        // Confirm the rooms booked alongside (a guest-cancelled room stays cancelled).
        for (const id of companionIds) {
          await tx.reservation.updateMany({
            where: { id, status: { in: [ReservationStatus.HOLD, ReservationStatus.EXPIRED] } },
            data: { status: ReservationStatus.CONFIRMED, confirmedAt: new Date(), holdExpiresAt: null, cancelledAt: null },
          });
        }
        await tx.$executeRaw`RELEASE SAVEPOINT confirm_stay`;
      } catch (e) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT confirm_stay`;
        if (!isExclusionViolation(e)) throw e;
        await tx.payment.update({ where: { id: trigger.id }, data: { refundStatus: 'PENDING', failureReason: 'Paid after hold expiry; dates no longer available — refund required' } });
        await this.audit.record({ action: 'reservation.late_payment.refund_required', entityType: 'reservation', entityId: r.id, divisionId: trigger.divisionId }, tx);
        return [{
          userId: r.userId,
          type: 'reservation.payment_after_expiry',
          title: `We received your payment for ${r.reservationNumber}`,
          body: `Unfortunately your hold expired and the dates were booked by another guest. A refund of ${formatNgn(trigger.amountMinor)} will be processed.`,
          data: { reservationId: r.id },
          email: true,
        }];
      }
    }
    return [{
      userId: r.userId,
      type: 'reservation.confirmed',
      title: `Reservation ${r.reservationNumber} confirmed`,
      body: `Your stay at ${r.unit.property.name} (${r.room ? `${r.room.name}, ` : ''}${r.unit.name}) from ${formatDateOnly(r.checkIn)} to ${formatDateOnly(r.checkOut)} is confirmed.${summary.outstandingMinor > 0n ? ` Balance due: ${formatNgn(summary.outstandingMinor)}.` : ''}`,
      data: { reservationId: r.id },
      email: true,
    }];
  }

  // ---------------------------------------------------------------------------

  private async transition(id: string, from: ReservationStatus, to: ReservationStatus, actorId: string | null, note?: string): Promise<boolean> {
    const res = await this.prisma.reservation.updateMany({
      where: { id, status: from },
      data: {
        status: to,
        cancelledAt: to === ReservationStatus.CANCELLED || to === ReservationStatus.EXPIRED ? new Date() : undefined,
        cancellationReason: to === ReservationStatus.CANCELLED ? note : undefined,
      },
    });
    if (res.count !== 1) return false;
    if (to === ReservationStatus.CANCELLED || to === ReservationStatus.EXPIRED) {
      await this.prisma.payment.updateMany({ where: { reservationId: id, status: { in: ['INITIALIZED', 'PENDING'] } }, data: { status: 'ABANDONED' } });
    }
    const division = await this.divisions.byCode(DivisionCode.LUXURY_APARTMENTS);
    await this.audit.record({ actorId, action: `reservation.${to.toLowerCase()}`, entityType: 'reservation', entityId: id, divisionId: division.id, changes: { from, to, note } });
    return true;
  }

  private parseStay(checkInStr: string, checkOutStr: string) {
    const checkIn = parseDateOnly(checkInStr, 'checkIn');
    const checkOut = parseDateOnly(checkOutStr, 'checkOut');
    const nights = nightsBetween(checkIn, checkOut);
    if (nights < 1) throw new BadRequestException('checkOut must be after checkIn');
    const today = todayInZone(this.config.get('BUSINESS_TIMEZONE'));
    if (checkIn < today) throw new BadRequestException('checkIn cannot be in the past');
    if (nightsBetween(today, checkIn) > MAX_ADVANCE_DAYS) throw new BadRequestException(`Bookings open ${MAX_ADVANCE_DAYS} days in advance`);
    return { checkIn, checkOut, nights };
  }

  private assertStayRules(unit: { minNights: number; maxNights: number; maxGuests: number }, nights: number, guests?: number) {
    if (nights < unit.minNights) throw new BadRequestException(`Minimum stay is ${unit.minNights} night(s)`);
    if (nights > unit.maxNights) throw new BadRequestException(`Maximum stay is ${unit.maxNights} nights`);
    if (guests && guests > unit.maxGuests) throw new BadRequestException(`This apartment sleeps up to ${unit.maxGuests} guests`);
  }

  private price(
    unit: { id: string; nightlyRateMinor: bigint; cleaningFeeMinor: bigint; cautionDepositMinor: bigint },
    room: { id: string; nightlyRateMinor: bigint; cleaningFeeMinor: bigint; cautionDepositMinor: bigint } | null,
    checkIn: Date,
    checkOut: Date,
    nights: number,
  ): StayQuote {
    const rates = room ?? unit;
    const accommodationMinor = multiplyMinor(rates.nightlyRateMinor, nights);
    return {
      unitId: unit.id,
      roomId: room?.id ?? null,
      checkIn: formatDateOnly(checkIn),
      checkOut: formatDateOnly(checkOut),
      nights,
      nightlyRateMinor: rates.nightlyRateMinor,
      accommodationMinor,
      // No cleaning fee is charged (owner's decision, 10 November 2026).
      cleaningFeeMinor: 0n,
      cautionDepositMinor: rates.cautionDepositMinor,
      totalMinor: accommodationMinor + rates.cautionDepositMinor,
      currency: 'NGN',
    };
  }

  private async availableUnits(unitIds: string[], checkIn: Date, checkOut: Date): Promise<Set<string>> {
    if (!unitIds.length) return new Set();
    // Any stay in the unit, including one room, stops the whole unit being booked.
    const { booked, blocked } = await this.occupancy(unitIds, checkIn, checkOut);
    const taken = new Set([...booked, ...blocked].map((r) => r.unitId));
    return new Set(unitIds.filter((id) => !taken.has(id)));
  }

  /** A room is free unless the unit is blocked, the whole unit is booked, or that room is booked. */
  private async availableRooms(rooms: { id: string; unitId: string; slot: number }[], checkIn: Date, checkOut: Date): Promise<Set<string>> {
    if (!rooms.length) return new Set();
    const { booked, blocked } = await this.occupancy([...new Set(rooms.map((r) => r.unitId))], checkIn, checkOut);
    const blockedUnits = new Set(blocked.map((b) => b.unitId));
    return new Set(
      rooms
        .filter((room) => !blockedUnits.has(room.unitId) && !booked.some((b) => b.unitId === room.unitId && (b.roomSlot === null || b.roomSlot === room.slot)))
        .map((room) => room.id),
    );
  }

  private async occupancy(unitIds: string[], checkIn: Date, checkOut: Date) {
    const now = new Date();
    const [booked, blocked] = await Promise.all([
      this.prisma.reservation.findMany({
        where: {
          unitId: { in: unitIds },
          checkIn: { lt: checkOut },
          checkOut: { gt: checkIn },
          OR: [
            { status: { in: [ReservationStatus.CONFIRMED, ReservationStatus.CHECKED_IN] } },
            { status: ReservationStatus.HOLD, holdExpiresAt: { gt: now } },
          ],
        },
        select: { unitId: true, roomSlot: true },
      }),
      this.prisma.unitBlackout.findMany({ where: { unitId: { in: unitIds }, startDate: { lt: checkOut }, endDate: { gt: checkIn } }, select: { unitId: true } }),
    ]);
    return { booked, blocked };
  }

  private async activeRoom(unitId: string, roomId: string) {
    const room = await this.prisma.apartmentRoom.findFirst({ where: { id: roomId, unitId, ...SELLABLE_ROOM } });
    if (!room) throw new NotFoundException('Room not found');
    return room;
  }

  private async activeUnit(unitId: string) {
    const unit = await this.prisma.apartmentUnit.findUnique({ where: { id: unitId }, include: { property: true } });
    if (!unit || unit.status !== ListingStatus.ACTIVE || unit.property.status !== ListingStatus.ACTIVE || unit.verification !== RecordVerification.VERIFIED || unit.readiness !== UnitReadiness.READY) {
      throw new NotFoundException('Apartment not found');
    }
    return unit;
  }

  private unitMoney<T extends { nightlyRateMinor?: number; cautionDepositMinor?: number; cleaningFeeMinor?: number }>(dto: T) {
    return {
      ...dto,
      nightlyRateMinor: dto.nightlyRateMinor !== undefined ? BigInt(dto.nightlyRateMinor) : undefined,
      cautionDepositMinor: dto.cautionDepositMinor !== undefined ? BigInt(dto.cautionDepositMinor) : undefined,
      cleaningFeeMinor: dto.cleaningFeeMinor !== undefined ? BigInt(dto.cleaningFeeMinor) : undefined,
    };
  }
}

const reservationInclude = {
  room: { select: { id: true, name: true } },
  unit: { select: { id: true, code: true, name: true, property: { select: { id: true, name: true, slug: true, city: true, addressLine: true, checkInTime: true, checkOutTime: true } } } },
  /** Rooms booked together with this one. */
  companions: { select: { id: true, reservationNumber: true, status: true, totalMinor: true, room: { select: { id: true, name: true } } }, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.ReservationInclude;

const payableInclude = {
  room: true,
  unit: { include: { property: true } },
  companions: { include: { room: true } },
} satisfies Prisma.ReservationInclude;

const paymentSelect = {
  orderBy: { createdAt: 'desc' as const },
  select: { id: true, reference: true, status: true, amountMinor: true, paidAt: true, refundStatus: true },
};
