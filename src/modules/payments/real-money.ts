import { Prisma } from '@prisma/client';

/** Once Paystack is live, its old test-mode payments (no real money) stay out of the payment lists and the revenue. */
export const realMoney = (): Prisma.PaymentWhereInput => (process.env.PAYSTACK_MODE === 'live' ? { isTest: false } : {});

/** The payments list, sorted by one of its columns. */
export function paymentOrder(sort = 'date', dir: 'asc' | 'desc' = 'desc'): Prisma.PaymentOrderByWithRelationInput[] {
  const by: Record<string, Prisma.PaymentOrderByWithRelationInput> = { amount: { amountMinor: dir }, status: { status: dir }, method: { method: dir }, customer: { user: { email: dir } }, date: { createdAt: dir } };
  return [by[sort] ?? by.date, { createdAt: 'desc' }, { id: 'asc' }];
}

/** Finds payments by reference, customer, or the number of what was paid for. */
export function paymentSearch(q?: string): Prisma.PaymentWhereInput {
  const term = q?.trim();
  if (!term) return {};
  const has = { contains: term, mode: 'insensitive' as const };
  return {
    OR: [
      { reference: has }, { receiptNumber: has }, { payerName: has }, { user: { OR: [{ email: has }, { contactEmail: has }] } },
      { order: { orderNumber: has } }, { reservation: { reservationNumber: has } }, { serviceBooking: { bookingNumber: has } }, { spaAppointment: { appointmentNumber: has } },
    ],
  };
}
