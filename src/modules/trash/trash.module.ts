import { BadRequestException, Body, ConflictException, Controller, Get, Global, HttpCode, Injectable, Module, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsIn, IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { CurrentUser, RequirePermissions } from '../../common/decorators/auth.decorators';
import { PaginationQueryDto, pageArgs, paginate } from '../../common/dto/pagination.dto';
import { isExclusionViolation } from '../../common/filters/prisma-exception.filter';
import { PrismaService, Tx } from '../../prisma/prisma.service';
import { AuthUser } from '../access/auth-user';
import { P, PermissionCode } from '../access/permissions';
import { AuditService } from '../audit/audit.service';
import { InventoryService } from '../inventory/inventory.service';

interface Row {
  id: string;
  divisionId: string;
  label: string;
  detail?: string | null;
  /** Money was received on it, so only a manager may delete it. */
  paid?: boolean;
  /** What to put back when the delete is undone. */
  previous: Record<string, string | boolean>;
  /** What changes on the record besides being hidden. */
  change: Record<string, unknown>;
}
interface Kind {
  /** Prisma model. */
  model: string;
  /** Column that hides the record. */
  column: 'deletedAt' | 'archivedAt';
  permission: PermissionCode;
  include?: object;
  row: (r: any) => Omit<Row, 'id'>;
  /** Column in payments, for what customers pay for. */
  payable?: string;
}

const CLOSED = ['CANCELLED', 'EXPIRED', 'COMPLETED', 'NO_SHOW'];
/** A booking that is deleted no longer holds its time, room or date. */
const booking = (r: any, label: string, detail: string, divisionId: string) => ({
  divisionId, label, detail, paid: r.amountPaidMinor > 0n, previous: { status: r.status }, change: CLOSED.includes(r.status) ? {} : { status: 'CANCELLED' },
});
const listing = (r: any, divisionId = r.divisionId, detail?: string) => ({ divisionId, label: r.name, detail, previous: { status: r.status }, change: { status: 'ARCHIVED' } });
/** Names that must be unique are freed, so a new one can use the same name. */
const retired = (name: string, id: string) => `${name} (deleted ${id.slice(0, 8)})`;
const onOff = (r: any, label: string, detail?: string | null) => ({ divisionId: r.divisionId, label, detail, previous: { isActive: r.isActive }, change: { isActive: false } });

export const TRASH: Record<string, Kind> = {
  order: {
    model: 'order', column: 'archivedAt', permission: P.ordersManage, include: { items: true }, payable: 'orderId',
    // An unpaid order that is still open is cancelled; anything else keeps its status.
    row: (r) => ({ divisionId: r.divisionId, label: r.orderNumber, detail: r.items.map((i: any) => `${i.quantity} x ${i.productName}`).join(', '), paid: r.amountPaidMinor > 0n, previous: { status: r.status }, change: r.status === 'PENDING' ? { status: 'CANCELLED', cancelledAt: new Date() } : {} }),
  },
  appointment: { model: 'spaAppointment', column: 'deletedAt', permission: P.bookingsManage, include: { treatment: true }, payable: 'spaAppointmentId', row: (r) => booking(r, r.appointmentNumber, r.treatment.name, r.treatment.divisionId) },
  booking: { model: 'serviceBooking', column: 'deletedAt', permission: P.bookingsManage, include: { offering: true }, payable: 'serviceBookingId', row: (r) => booking(r, r.bookingNumber, r.offering.name, r.divisionId) },
  reservation: { model: 'reservation', column: 'deletedAt', permission: P.bookingsManage, include: { unit: { include: { property: true } } }, payable: 'reservationId', row: (r) => booking(r, r.reservationNumber, `${r.unit.name}, ${r.unit.property.name}`, r.unit.property.divisionId) },
  product: { model: 'product', column: 'deletedAt', permission: P.catalogManage, row: (r) => listing(r) },
  treatment: { model: 'spaTreatment', column: 'deletedAt', permission: P.listingsManage, row: (r) => onOff(r, r.name, r.category) },
  therapist: { model: 'spaPractitioner', column: 'deletedAt', permission: P.listingsManage, row: (r) => onOff(r, r.displayName) },
  service: { model: 'serviceOffering', column: 'deletedAt', permission: P.listingsManage, row: (r) => onOff(r, r.name, r.category) },
  vehicle: { model: 'vehicle', column: 'deletedAt', permission: P.listingsManage, row: (r) => ({ ...listing(r), label: `${r.year} ${r.make} ${r.model}` }) },
  property: { model: 'property', column: 'deletedAt', permission: P.listingsManage, row: (r) => listing(r) },
  unit: { model: 'apartmentUnit', column: 'deletedAt', permission: P.listingsManage, include: { property: true }, row: (r) => { const l = listing(r, r.property.divisionId, r.property.name); return { ...l, previous: { ...l.previous, code: r.code }, change: { ...l.change, code: retired(r.code, r.id) } }; } },
  room: { model: 'apartmentRoom', column: 'deletedAt', permission: P.listingsManage, include: { unit: { include: { property: true } } }, row: (r) => listing(r, r.unit.property.divisionId, r.unit.name) },
  zone: { model: 'deliveryZone', column: 'deletedAt', permission: P.deliveriesManage, row: (r) => ({ divisionId: r.divisionId, label: r.name, detail: r.state, previous: { isActive: r.isActive, name: r.name }, change: { isActive: false, name: retired(r.name, r.id) } }) },
  enquiry: { model: 'vehicleInquiry', column: 'deletedAt', permission: P.inquiriesManage, include: { vehicle: true }, row: (r) => ({ divisionId: r.vehicle.divisionId, label: r.contactName, detail: `${r.vehicle.year} ${r.vehicle.make} ${r.vehicle.model}`, paid: r.amountPaidMinor > 0n, previous: {}, change: {} }) },
  quotation: { model: 'quotation', column: 'deletedAt', permission: P.quotationsManage, row: (r) => ({ divisionId: r.divisionId, label: r.quoteNumber, detail: r.subject, paid: r.amountPaidMinor > 0n, previous: {}, change: {} }) },
  logistics: { model: 'logisticsRequest', column: 'deletedAt', permission: P.logisticsManage, row: (r) => ({ divisionId: r.divisionId, label: r.trackingNumber, detail: r.packageDescription, paid: r.amountPaidMinor > 0n, previous: {}, change: {} }) },
};
const KINDS = Object.keys(TRASH);
const PERMISSIONS = [...new Set(Object.values(TRASH).map((k) => k.permission))];

class TrashDto {
  @ApiProperty({ enum: KINDS }) @IsIn(KINDS) kind: string;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayNotEmpty() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) ids: string[];
}
class TrashQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: KINDS }) @IsOptional() @IsIn(KINDS) kind?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 120) q?: string;
}

export interface TrashResult {
  deleted: number;
  /** What was deleted, so the dashboard can offer Undo. */
  ids: string[];
  skipped: { label: string; reason: string }[];
  notFound: number;
}

/**
 * Deleting in the dashboard, the same way for everything: the item leaves every list at once (staff and customers)
 * and can be put back from "Recently deleted". Nothing is erased, because payments, stock history and the activity
 * log are protected records that point at it.
 */
@Injectable()
export class TrashService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly inventory: InventoryService,
  ) {}

  async remove(user: AuthUser, kindName: string, ids: string[]): Promise<TrashResult> {
    const kind = TRASH[kindName];
    if (kindName === 'reservation') ids = await this.wholeGroups(ids);
    ids = [...new Set(ids)];
    const rows: any[] = await (this.prisma as any)[kind.model].findMany({ where: { id: { in: ids }, [kind.column]: null }, include: kind.include });
    const done: string[] = [];
    const skipped: TrashResult['skipped'] = [];
    for (const r of rows) {
      const row = kind.row(r);
      if (!user.can(kind.permission, row.divisionId)) { skipped.push({ label: row.label, reason: 'Not your department' }); continue; }
      if (row.paid && !user.can(P.rolesAssign, row.divisionId)) { skipped.push({ label: row.label, reason: 'Money was paid on it, so a manager must delete it' }); continue; }
      const ok = await this.prisma.$transaction(async (tx) => {
        // Only if nothing changed since it was read (for example a payment arriving at the same moment).
        const same = { ...row.previous, ...(row.paid === undefined ? {} : { amountPaidMinor: r.amountPaidMinor }) };
        const res = await (tx as any)[kind.model].updateMany({ where: { id: r.id, [kind.column]: null, ...same }, data: { ...row.change, [kind.column]: new Date() } });
        if (res.count !== 1) return false;
        if (row.change.status === 'CANCELLED' && kind.payable) {
          await tx.payment.updateMany({ where: { [kind.payable]: r.id, status: { in: ['INITIALIZED', 'PENDING'] } } as Prisma.PaymentWhereInput, data: { status: 'ABANDONED' } });
          if (kindName === 'order') await this.releaseOrder(tx, r, user.id);
        }
        const item = { divisionId: row.divisionId, label: row.label, detail: row.detail?.slice(0, 300) ?? null, previous: row.previous as Prisma.InputJsonValue, deletedById: user.id, deletedAt: new Date() };
        await tx.deletedItem.upsert({ where: { kind_recordId: { kind: kindName, recordId: r.id } }, create: { kind: kindName, recordId: r.id, ...item }, update: item });
        await this.audit.record({ actorId: user.id, action: `${kindName}.delete`, entityType: kindName, entityId: r.id, divisionId: row.divisionId, changes: { label: row.label, ...row.previous } }, tx);
        return true;
      });
      if (ok) done.push(r.id);
      else skipped.push({ label: row.label, reason: 'It changed while you were deleting it. Please try again' });
    }
    return { deleted: done.length, ids: done, skipped, notFound: ids.length - rows.length };
  }

  async restore(user: AuthUser, kindName: string, ids: string[]) {
    const kind = TRASH[kindName];
    const items = await this.prisma.deletedItem.findMany({ where: { kind: kindName, recordId: { in: ids } } });
    let restored = 0;
    const skipped: TrashResult['skipped'] = [];
    for (const item of items) {
      if (!user.can(kind.permission, item.divisionId)) { skipped.push({ label: item.label, reason: 'Not your department' }); continue; }
      const previous = (item.previous ?? {}) as Record<string, string | boolean>;
      // An unpaid order gave its stock back when it was deleted, so it returns as a cancelled order.
      const back = kindName === 'order' ? {} : previous;
      try {
        await this.prisma.$transaction(async (tx) => {
          await (tx as any)[kind.model].update({ where: { id: item.recordId }, data: { ...back, [kind.column]: null } });
          await tx.deletedItem.delete({ where: { id: item.id } });
          await this.audit.record({ actorId: user.id, action: `${kindName}.restore`, entityType: kindName, entityId: item.recordId, divisionId: item.divisionId, changes: { label: item.label } }, tx);
        });
        restored++;
      } catch (e) {
        if (isExclusionViolation(e)) skipped.push({ label: item.label, reason: 'Its time or dates have since been booked by someone else' });
        else if ((e as { code?: string })?.code === 'P2002') skipped.push({ label: item.label, reason: 'Something else now uses the same name or code' });
        else throw e;
      }
    }
    if (!restored && skipped.length === 1) throw new ConflictException(`${skipped[0].label}: ${skipped[0].reason}`);
    if (!items.length) throw new BadRequestException('Nothing to put back: it may already have been restored');
    return { restored, skipped };
  }

  async list(user: AuthUser, q: TrashQueryDto) {
    const mine: Prisma.DeletedItemWhereInput[] = KINDS.filter((k) => !q.kind || k === q.kind).map((k) => {
      const allowed = user.divisionFilter(TRASH[k].permission);
      return { kind: k, ...(allowed ? { divisionId: { in: allowed } } : {}) };
    });
    const term = q.q?.trim();
    const where: Prisma.DeletedItemWhereInput = { AND: [{ OR: mine }, ...(term ? [{ OR: [{ label: { contains: term, mode: 'insensitive' as const } }, { detail: { contains: term, mode: 'insensitive' as const } }] }] : [])] };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.deletedItem.findMany({ where, orderBy: { deletedAt: 'desc' }, ...pageArgs(q) }),
      this.prisma.deletedItem.count({ where }),
    ]);
    const people = new Map((await this.prisma.user.findMany({ where: { id: { in: rows.map((r) => r.deletedById).filter((x): x is string => !!x) } }, select: { id: true, email: true } })).map((u) => [u.id, u.email]));
    return paginate(rows.map(({ previous, ...r }) => ({ ...r, deletedBy: r.deletedById ? people.get(r.deletedById) ?? null : null })), total, q);
  }

  /** Rooms booked together are one booking with one payment: they go together. */
  private async wholeGroups(ids: string[]) {
    const picked = await this.prisma.reservation.findMany({ where: { id: { in: ids } }, select: { id: true, groupLeadId: true } });
    const leads = picked.map((r) => r.groupLeadId ?? r.id);
    const all = await this.prisma.reservation.findMany({ where: { OR: [{ id: { in: leads } }, { groupLeadId: { in: leads } }] }, select: { id: true } });
    return [...new Set([...ids, ...all.map((r) => r.id)])];
  }

  /** An open unpaid order gives its reserved stock back. */
  private async releaseOrder(tx: Tx, o: any, actorId: string) {
    if (o.stockLocationId) await this.inventory.release(tx, o.stockLocationId, o.items.map((i: any) => ({ variantId: i.variantId, quantity: i.quantity })), o.id);
    await tx.delivery.updateMany({ where: { orderId: o.id }, data: { status: 'CANCELLED' } });
    await tx.orderStatusHistory.create({ data: { orderId: o.id, fromStatus: 'PENDING', toStatus: 'CANCELLED', actorId, note: 'Deleted by staff' } });
  }
}

@ApiTags('Admin · Recently deleted')
@Controller('admin/trash')
export class TrashController {
  constructor(private readonly trash: TrashService) {}

  @Get()
  @RequirePermissions(...PERMISSIONS)
  @ApiOperation({ summary: 'What was deleted in the dashboard, newest first' })
  list(@CurrentUser() user: AuthUser, @Query() q: TrashQueryDto) {
    return this.trash.list(user, q);
  }

  @Post('delete')
  @HttpCode(200)
  @RequirePermissions(...PERMISSIONS)
  @ApiOperation({ summary: 'Delete one or many items of a kind. They leave every list at once and can be restored.' })
  remove(@CurrentUser() user: AuthUser, @Body() dto: TrashDto) {
    return this.trash.remove(user, dto.kind, dto.ids);
  }

  @Post('restore')
  @HttpCode(200)
  @RequirePermissions(...PERMISSIONS)
  @ApiOperation({ summary: 'Put deleted items back as they were' })
  restore(@CurrentUser() user: AuthUser, @Body() dto: TrashDto) {
    return this.trash.restore(user, dto.kind, dto.ids);
  }
}

@Global()
@Module({ providers: [TrashService], controllers: [TrashController], exports: [TrashService] })
export class TrashModule {}
