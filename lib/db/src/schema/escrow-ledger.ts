import { pgTable, serial, integer, text, numeric, timestamp, uniqueIndex, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { sellerOrdersTable } from "./seller-orders.js";
import { ordersTable } from "./orders.js";
import { usersTable } from "./users.js";

export const escrowLedgerTable = pgTable("escrow_ledger", {
  id: serial("id").primaryKey(),
  sellerOrderId: integer("seller_order_id").notNull().references(() => sellerOrdersTable.id),
  orderId: integer("order_id").notNull().references(() => ordersTable.id),
  sellerId: integer("seller_id").notNull().references(() => usersTable.id),
  currency: text("currency").notNull().default("Pi"),
  grossAmount: numeric("gross_amount", { precision: 18, scale: 6 }).notNull(),
  commissionPercent: numeric("commission_percent", { precision: 8, scale: 4 }).notNull(),
  commissionAmount: numeric("commission_amount", { precision: 18, scale: 6 }).notNull(),
  sellerAmount: numeric("seller_amount", { precision: 18, scale: 6 }).notNull(),
  status: text("status").notNull().default("held"),
  buyerConfirmedAt: timestamp("buyer_confirmed_at", { withTimezone: true }),
  releaseRequestedAt: timestamp("release_requested_at", { withTimezone: true }),
  releasePaymentId: text("release_payment_id"),
  releaseTxid: text("release_txid"),
  releasedAt: timestamp("released_at", { withTimezone: true }),
  refundPaymentId: text("refund_payment_id"),
  refundTxid: text("refund_txid"),
  refundedAt: timestamp("refunded_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => ({
  sellerOrderUnique: uniqueIndex("escrow_ledger_seller_order_unique").on(table.sellerOrderId),
  statusIndex: index("escrow_ledger_status_idx").on(table.status),
  sellerIndex: index("escrow_ledger_seller_idx").on(table.sellerId),
  amountsNonnegative: check("escrow_ledger_amounts_nonnegative", sql`${table.grossAmount} >= 0 AND ${table.commissionAmount} >= 0 AND ${table.sellerAmount} >= 0`),
  statusAllowed: check("escrow_ledger_status_check", sql`${table.status} IN ('held','release_requested','release_submitted','released','refund_requested','refund_submitted','refunded','disputed','manual_review')`),
}));

export type EscrowLedgerEntry = typeof escrowLedgerTable.$inferSelect;
