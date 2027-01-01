import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  OnModuleInit,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags, PartialType } from '@nestjs/swagger';
import { BookingStatus, Payment, PaymentPurpose, PaymentStatus, Prisma, RecordVerification, ServiceMode, ServicePricingType } from '@prisma/client';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from 'class-validator';
import { homeAddressFor } from '../../common/utils/address';
import { Authenticated, CurrentUser, Public, RequirePermissions } from '../../common/decorators/auth.decorators';
import { PaginationQueryDto, pageArgs, paginate } from '../../common/dto/pagination.dto';
import { formatNgn } from '../../common/utils/money';
import { businessNumber, withUniqueRetry } from '../../common/utils/references';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AuthUser } from '../access/auth-user';
import { P } from '../access/permissions';
import { AuditService } from '../audit/audit.service';
import { MinorAmount } from '../catalog/catalog.dto';
import { DivisionsService } from '../divisions/divisions.service';
import { NotificationsService, NotifyInput } from '../notifications/notifications.service';
import { PayableContext, PayableHandler, PayableRegistry } from '../payments/payable.registry';
import { PaymentSummary } from '../payments/payment-ledger.service';
import { PaymentPolicyService } from '../payments/payment-policy.service';
import { markInApp } from '../../common/in-app';

/** Services customers see: confirmed ones, or any with a price and a photo (owner, 11 November 2026). Never development samples. */
const SHOWN_SERVICE: Prisma.ServiceOfferingWhereInput[] = [{ verification: RecordVerification.VERIFIED }, { verification: { not: RecordVerification.DEV_SAMPLE }, basePriceMinor: { not: null }, imageUrl: { not: null } }];

class CreateOfferingDto {
  @ApiProperty({ example: 'automobiles' }) @IsString() division: string;
  @ApiProperty({ example: 'AUT-SERVICE-MINOR' }) @Matches(/^[A-Z0-9][A-Z0-9-]{2,47}$/) code: string;
  @ApiProperty() @IsString() @Length(2, 120) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 3000) description?: string;
  @ApiProperty({ enum: ServicePricingType }) @IsEnum(ServicePricingType) pricingType: ServicePricingType;
  @ApiPropertyOptional({ description: 'kobo' }) @IsOptional() @MinorAmount() @IsInt() @Min(0) basePriceMinor?: number;
  @ApiPropertyOptional({ description: 'kobo' }) @IsOptional() @MinorAmount() @IsInt() @Min(0) depositMinor?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(5) durationMinutes?: number;
  @ApiPropertyOptional({ example: 'Lab tests', description: 'Groups services in the app' }) @IsOptional() @IsString() @Length(0, 60) category?: string;
  @ApiPropertyOptional({ enum: ServiceMode, description: 'At a Nimpat location, at the customer\'s home, or either' }) @IsOptional() @IsEnum(ServiceMode) serviceMode?: ServiceMode;
  @ApiPropertyOptional({ description: 'kobo, added to a fixed price for a home visit' }) @IsOptional() @MinorAmount() @IsInt() @Min(0) homeFeeMinor?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(9999) sortOrder?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}
class UpdateOfferingDto extends PartialType(CreateOfferingDto) {}

class CreateBookingDto {
  @ApiProperty() @IsString() offeringId: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() scheduledStart?: string;
  @ApiPropertyOptional({ description: 'When it ends, e.g. when a hired car comes back (needs scheduledStart)' }) @IsOptional() @IsDateString() scheduledEnd?: string;
  @ApiPropertyOptional({ description: 'Service-specific details, e.g. vehicle make/model/plate' }) @IsOptional() @IsObject() details?: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 1000) customerNote?: string;
  @ApiPropertyOptional({ description: 'Come to the customer (only for services offered at home)' }) @IsOptional() @IsBoolean() atHome?: boolean;
  @ApiPropertyOptional({ description: 'One of your saved addresses, for a home visit' }) @IsOptional() @IsUUID() addressId?: string;
}

class AdminUpdateBookingDto {
  @ApiPropertyOptional({ enum: BookingStatus }) @IsOptional() @IsEnum(BookingStatus) status?: BookingStatus;
  @ApiPropertyOptional() @IsOptional() @IsDateString() scheduledStart?: string;
  @ApiPropertyOptional() @IsOptional() @IsDateString() scheduledEnd?: string;
  @ApiPropertyOptional({ description: 'Final price in kobo (required before PENDING for quoted services)' })
  @IsOptional() @MinorAmount() @IsInt() @Min(1) priceMinor?: number;
}

class BookingQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() division?: string;
  @ApiPropertyOptional({ enum: BookingStatus }) @IsOptional() @IsEnum(BookingStatus) status?: BookingStatus;
}

/** The longest booking a customer can make in the app (for example a car hire). */
const MAX_BOOKING_DAYS = 90;

const big = (n: number | undefined) => (n !== undefined ? BigInt(n) : undefined);

const BOOKING_TRANSITIONS: Partial<Record<BookingStatus, BookingStatus[]>> = {
  REQUESTED: ['PENDING', 'CONFIRMED', 'CANCELLED'],
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'NO_SHOW'],
  IN_PROGRESS: ['COMPLETED'],
};

/**
 * Generic bookable services for any division: automotive servicing and
 * detailing, media/event equipment rental, interior design consultations,
 * entertainment experiences. Staff confirm, price (if quoted) and request
 * payment (PENDING → purpose SERVICE_BOOKING). The department policy decides
 * whether a verified deposit, full payment or staff approval confirms it.
 */
@Injectable()
export class ServicesService implements OnModuleInit, PayableHandler {
  readonly purpose = PaymentPurpose.SERVICE_BOOKING;

  constructor(
    private readonly prisma: PrismaService,
    private readonly divisions: DivisionsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly payables: PayableRegistry,
    private readonly policies: PaymentPolicyService,
  ) {}

  onModuleInit() {
    this.payables.register(this);
  }

  /** Every offering (active or not) in divisions the user manages. */
  async adminListOfferings(user: AuthUser, division?: string) {
    const where: Prisma.ServiceOfferingWhereInput = { deletedAt: null };
    if (division) {
      const d = await this.divisions.resolve(division);
      user.assertCan(P.listingsManage, d.id);
      where.divisionId = d.id;
    } else {
      const allowed = user.divisionFilter(P.listingsManage);
      if (allowed) where.divisionId = { in: allowed };
    }
    const rows = await this.prisma.serviceOffering.findMany({
      where,
      orderBy: [{ division: { sortOrder: 'asc' } }, { name: 'asc' }],
      include: { division: { select: { code: true, name: true, slug: true } } },
    });
    // "In the app": the customers' own services query, run on these services.
    const shown = new Set((await this.prisma.serviceOffering.findMany({ where: { id: { in: rows.map((r) => r.id) }, isActive: true, OR: SHOWN_SERVICE }, select: { id: true } })).map((o) => o.id));
    return markInApp(rows, shown, (o) => {
      if (!o.isActive) return 'Removed';
      if (o.verification === RecordVerification.DEV_SAMPLE) return 'Development sample';
      if (o.basePriceMinor === null) return 'No price';
      if (!o.imageUrl) return 'No photo';
      return 'Not confirmed';
    });
  }

  async listOfferings(division?: string) {
    const where: Prisma.ServiceOfferingWhereInput = { isActive: true, OR: SHOWN_SERVICE };
    if (division) where.divisionId = (await this.divisions.resolve(division)).id;
    return this.prisma.serviceOffering.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { category: 'asc' }, { name: 'asc' }],
      include: { division: { select: { code: true, name: true, slug: true } } },
    });
  }

  async book(user: AuthUser, dto: CreateBookingDto) {
    const offering = await this.prisma.serviceOffering.findFirst({ where: { id: dto.offeringId, isActive: true, OR: SHOWN_SERVICE } });
    if (!offering) throw new NotFoundException('Service not found');
    const start = dto.scheduledStart ? new Date(dto.scheduledStart) : undefined;
    if (start && start < new Date()) throw new BadRequestException('Please choose a start time in the future');
    // A hire runs from start to end (car hire: pick-up to return). Otherwise the service lasts its usual length.
    const end = dto.scheduledEnd ? new Date(dto.scheduledEnd) : start && offering.durationMinutes ? new Date(start.getTime() + offering.durationMinutes * 60_000) : undefined;
    if (dto.scheduledEnd) {
      if (!start) throw new BadRequestException('Please choose when it starts as well as when it ends');
      if (end! <= start) throw new BadRequestException('The return time must be after the pick-up time');
      if (end!.getTime() - start.getTime() > MAX_BOOKING_DAYS * 86_400_000) throw new BadRequestException(`Bookings in the app can last up to ${MAX_BOOKING_DAYS} days. For longer, please call us.`);
    }
    // Where it happens: a home-only service always comes to the customer; "either" follows their choice.
    const atHome = offering.serviceMode === ServiceMode.AT_HOME || (offering.serviceMode === ServiceMode.EITHER && dto.atHome === true);
    if (dto.atHome && offering.serviceMode === ServiceMode.AT_VENUE) throw new BadRequestException('This service is only offered at our location');
    const serviceAddress = atHome ? await homeAddressFor(this.prisma, user.id, dto.addressId) : undefined;
    const homeFeeMinor = atHome ? (offering.homeFeeMinor ?? 0n) : 0n;
    const fixedPrice = offering.pricingType === ServicePricingType.FIXED && offering.basePriceMinor !== null ? offering.basePriceMinor + homeFeeMinor : null;
    const division = await this.divisions.byId(offering.divisionId);
    const servicePolicy = await this.policies.get(offering.divisionId, PaymentPurpose.SERVICE_BOOKING);
    const booking = await withUniqueRetry(() =>
      this.prisma.serviceBooking.create({
        data: {
          bookingNumber: businessNumber(division.code, 'S'),
          offeringId: offering.id,
          divisionId: offering.divisionId,
          userId: user.id,
          scheduledStart: start,
          scheduledEnd: end,
          priceMinor: fixedPrice,
          depositRequiredMinor: fixedPrice ? this.policies.depositFor(servicePolicy, fixedPrice, offering.depositMinor) : 0n,
          atHome,
          serviceAddress,
          homeFeeMinor,
          details: dto.details as Prisma.InputJsonValue | undefined,
          customerNote: dto.customerNote,
        },
      }),
    );
    await this.audit.record({ actorId: user.id, action: 'service_booking.create', entityType: 'service_booking', entityId: booking.id, divisionId: offering.divisionId });
    return booking;
  }

  async mine(user: AuthUser, q: BookingQueryDto) {
    const where: Prisma.ServiceBookingWhereInput = { userId: user.id, status: q.status, deletedAt: null };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.serviceBooking.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(q), include: { offering: { select: { name: true, code: true, category: true } } } }),
      this.prisma.serviceBooking.count({ where }),
    ]);
    return paginate(rows, total, q);
  }

  async cancelMine(user: AuthUser, id: string) {
    const res = await this.prisma.serviceBooking.updateMany({
      where: { id, userId: user.id, status: { in: [BookingStatus.REQUESTED, BookingStatus.PENDING] }, amountPaidMinor: 0n },
      data: { status: BookingStatus.CANCELLED },
    });
    if (res.count !== 1) throw new BadRequestException('This booking cannot be cancelled online');
    return { ok: true };
  }

  async adminList(user: AuthUser, q: BookingQueryDto) {
    const where: Prisma.ServiceBookingWhereInput = { status: q.status, deletedAt: null };
    if (q.division) {
      const d = await this.divisions.resolve(q.division);
      user.assertCan(P.bookingsRead, d.id);
      where.divisionId = d.id;
    } else {
      const allowed = user.divisionFilter(P.bookingsRead);
      if (allowed) where.divisionId = { in: allowed };
    }
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.serviceBooking.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageArgs(q), include: { offering: true, user: { select: { email: true, isGuest: true, contactEmail: true, contactPhone: true, phone: true } } } }),
      this.prisma.serviceBooking.count({ where }),
    ]);
    return paginate(rows, total, q);
  }

  async adminUpdate(user: AuthUser, id: string, dto: AdminUpdateBookingDto) {
    const b = await this.prisma.serviceBooking.findUnique({ where: { id } });
    if (!b) throw new NotFoundException('Booking not found');
    user.assertCan(P.bookingsManage, b.divisionId);
    if (dto.status && dto.status !== b.status && !BOOKING_TRANSITIONS[b.status]?.includes(dto.status)) {
      throw new BadRequestException(`Cannot move booking from ${b.status} to ${dto.status}`);
    }
    const price = dto.priceMinor !== undefined ? BigInt(dto.priceMinor) : b.priceMinor;
    if (dto.status === BookingStatus.PENDING && !price) throw new BadRequestException('Set priceMinor before requesting payment');
    const offering = await this.prisma.serviceOffering.findUniqueOrThrow({ where: { id: b.offeringId } });
    const policy = await this.policies.get(b.divisionId, PaymentPurpose.SERVICE_BOOKING);
    if (dto.status === BookingStatus.CONFIRMED && policy.confirmationRule !== 'STAFF_APPROVAL' && price && b.amountPaidMinor < (b.depositRequiredMinor || 1n)) {
      throw new BadRequestException('This booking is confirmed by verified payment under the department policy');
    }
    const depositRequiredMinor = price ? this.policies.depositFor(policy, price, offering.depositMinor) : 0n;
    const updated = await this.prisma.serviceBooking.update({
      where: { id },
      data: {
        status: dto.status,
        priceMinor: dto.priceMinor !== undefined ? BigInt(dto.priceMinor) : undefined,
        depositRequiredMinor,
        scheduledStart: dto.scheduledStart ? new Date(dto.scheduledStart) : undefined,
        scheduledEnd: dto.scheduledEnd ? new Date(dto.scheduledEnd) : undefined,
      },
    });
    await this.audit.record({ actorId: user.id, action: 'service_booking.update', entityType: 'service_booking', entityId: id, divisionId: b.divisionId, changes: { ...dto } });
    if (dto.status && dto.status !== b.status) {
      await this.notifications.notify({
        userId: b.userId,
        type: `service_booking.${dto.status.toLowerCase()}`,
        title: `Booking ${b.bookingNumber}: ${dto.status.replace('_', ' ').toLowerCase()}`,
        body: dto.status === BookingStatus.PENDING ? `Your booking is ready for payment of ${formatNgn(price!)}${depositRequiredMinor > 0n ? ` (deposit ${formatNgn(depositRequiredMinor)})` : ''}.` : `Your booking ${b.bookingNumber} is now ${dto.status.replace('_', ' ').toLowerCase()}.`,
        data: { serviceBookingId: id },
        email: true,
      });
    }
    return updated;
  }

  async createOffering(user: AuthUser, dto: CreateOfferingDto) {
    const d = await this.divisions.resolve(dto.division);
    user.assertCan(P.listingsManage, d.id);
    const { division, basePriceMinor, depositMinor, homeFeeMinor, ...rest } = dto;
    const created = await this.prisma.serviceOffering.create({
      // Staff adding a service is the confirmation: it shows in the app at once and can be hidden from the dashboard.
      data: { ...rest, category: rest.category?.trim() || null, verification: RecordVerification.VERIFIED, verifiedAt: new Date(), verifiedById: user.id, divisionId: d.id, basePriceMinor: big(basePriceMinor), depositMinor: big(depositMinor), homeFeeMinor: big(homeFeeMinor) },
    });
    await this.audit.record({ actorId: user.id, action: 'service_offering.create', entityType: 'service_offering', entityId: created.id, divisionId: d.id });
    return created;
  }

  async updateOffering(user: AuthUser, id: string, dto: UpdateOfferingDto) {
    const o = await this.prisma.serviceOffering.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('Service not found');
    user.assertCan(P.listingsManage, o.divisionId);
    const { division, basePriceMinor, depositMinor, homeFeeMinor, ...rest } = dto;
    const updated = await this.prisma.serviceOffering.update({
      where: { id },
      data: { ...rest, ...(rest.category !== undefined ? { category: rest.category.trim() || null } : {}), basePriceMinor: big(basePriceMinor), depositMinor: big(depositMinor), homeFeeMinor: big(homeFeeMinor) },
    });
    await this.audit.record({ actorId: user.id, action: 'service_offering.update', entityType: 'service_offering', entityId: id, divisionId: o.divisionId, changes: { ...dto } });
    return updated;
  }

  async resolve(bookingId: string, user: AuthUser): Promise<PayableContext> {
    const b = await this.prisma.serviceBooking.findFirst({ where: { id: bookingId, userId: user.id }, include: { offering: true } });
    if (!b) throw new NotFoundException('Booking not found');
    return this.context(b);
  }

  async load(db: Tx | PrismaService, bookingId: string): Promise<PayableContext> {
    const b = await db.serviceBooking.findUnique({ where: { id: bookingId }, include: { offering: true } });
    if (!b) throw new NotFoundException('Booking not found');
    return this.context(b);
  }

  private context(b: Prisma.ServiceBookingGetPayload<{ include: { offering: true } }>): PayableContext {
    const priced = !!b.priceMinor && b.status !== BookingStatus.REQUESTED;
    const closed = b.status === BookingStatus.CANCELLED || b.status === BookingStatus.NO_SHOW;
    return {
      totalDueMinor: b.priceMinor ?? 0n,
      depositRequiredMinor: b.depositRequiredMinor,
      currency: 'NGN',
      divisionId: b.divisionId,
      userId: b.userId,
      label: b.bookingNumber,
      description: `${b.offering.name} — ${b.bookingNumber}`,
      acceptsPayments: priced && !closed,
      closedReason: closed ? `Booking is ${b.status.toLowerCase()}` : !priced ? 'This booking has not been priced and accepted yet' : undefined,
    };
  }

  async onPaymentStateChanged(tx: Tx, bookingId: string, summary: PaymentSummary, trigger: Payment): Promise<NotifyInput[]> {
    if (trigger.status !== PaymentStatus.SUCCESS) return [];
    const b = await tx.serviceBooking.findUniqueOrThrow({ where: { id: bookingId }, include: { offering: true } });
    const policy = await this.policies.get(b.divisionId, PaymentPurpose.SERVICE_BOOKING, tx);
    if (this.policies.confirmationMet(policy, summary)) {
      const res = await tx.serviceBooking.updateMany({ where: { id: b.id, status: { in: [BookingStatus.PENDING, BookingStatus.REQUESTED] } }, data: { status: BookingStatus.CONFIRMED } });
      if (res.count === 1) {
        return [{ userId: b.userId, type: 'service_booking.confirmed', title: `Booking ${b.bookingNumber} confirmed`, body: `Payment of ${formatNgn(trigger.amountMinor)} confirmed for ${b.offering.name}. Balance: ${formatNgn(summary.outstandingMinor)}.`, data: { serviceBookingId: b.id }, email: true }];
      }
    }
    return [{ userId: b.userId, type: 'service_booking.payment_received', title: `Payment received for ${b.bookingNumber}`, body: `We confirmed ${formatNgn(trigger.amountMinor)}. Balance: ${formatNgn(summary.outstandingMinor)}.`, data: { serviceBookingId: b.id } }];
  }
}

@ApiTags('Services & Bookings')
@Controller('services')
export class ServicesController {
  constructor(private readonly services: ServicesService) {}

  @Public() @Get()
  @ApiOperation({ summary: 'Bookable services, optionally for one division' })
  list(@Query('division') division?: string) {
    return this.services.listOfferings(division);
  }

  @Authenticated() @Post('bookings')
  @ApiOperation({ summary: 'Request a service booking' })
  book(@CurrentUser() user: AuthUser, @Body() dto: CreateBookingDto) {
    return this.services.book(user, dto);
  }

  @Authenticated() @Get('bookings')
  mine(@CurrentUser() user: AuthUser, @Query() q: BookingQueryDto) {
    return this.services.mine(user, q);
  }

  @Authenticated() @Post('bookings/:id/cancel') @HttpCode(200)
  cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.services.cancelMine(user, id);
  }
}

@ApiTags('Admin · Services & Bookings')
@Controller('admin/services')
export class AdminServicesController {
  constructor(private readonly services: ServicesService) {}

  @Get() @RequirePermissions(P.listingsManage)
  @ApiOperation({ summary: 'All services, rentals and listings, including switched-off ones' })
  list(@CurrentUser() user: AuthUser, @Query('division') division?: string) {
    return this.services.adminListOfferings(user, division);
  }

  @Post() @RequirePermissions(P.listingsManage)
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateOfferingDto) {
    return this.services.createOffering(user, dto);
  }

  @Patch(':id') @RequirePermissions(P.listingsManage)
  update(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateOfferingDto) {
    return this.services.updateOffering(user, id, dto);
  }

  @Get('bookings') @RequirePermissions(P.bookingsRead)
  bookings(@CurrentUser() user: AuthUser, @Query() q: BookingQueryDto) {
    return this.services.adminList(user, q);
  }

  @Patch('bookings/:id') @RequirePermissions(P.bookingsManage)
  @ApiOperation({ summary: 'Accept, price, schedule or close a booking' })
  updateBooking(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AdminUpdateBookingDto) {
    return this.services.adminUpdate(user, id, dto);
  }
}

@Module({ providers: [ServicesService], controllers: [ServicesController, AdminServicesController], exports: [ServicesService] })
export class ServicesModule {}
