import { asRpcMutation, asRpcQuery } from '@heddendorp/effect-angular-query';
import { CanonicalIban } from '@shared/iban';
import { CanonicalEmailAddress } from '@shared/notification-email';
import {
  extendStruct,
  literalUnion,
  PageLimit,
  PageOffset,
  pickStruct,
  positiveNumber,
} from '@shared/schema-utilities';
import { Schema } from 'effect';
import * as Rpc from 'effect/rpc/Rpc';
import * as RpcGroup from 'effect/rpc/RpcGroup';

import { Tenant } from '../../../types/custom/tenant';
import {
  RpcBadRequestError,
  RpcForbiddenError,
  RpcUnauthorizedError,
} from '../../errors/rpc-errors';
import {
  FinanceReceiptCalendarDate,
  FinanceReceiptMinorUnitAmount,
  FinanceReceiptPositiveMinorUnitAmount,
  validateFinanceReceiptAmounts,
} from '../../finance/receipt-values';
import { maximumFinanceReimbursementReceiptCount } from '../../finance/reimbursement';
import {
  FinanceResourceNotFoundError,
  FinanceRpcError,
  ReceiptMediaBadRequestError,
  ReceiptMediaInternalError,
  ReceiptMediaServiceUnavailableError,
} from './finance.errors';

export const FinanceReceiptStatus = literalUnion(
  'approved',
  'refunded',
  'rejected',
  'submitted',
);
export type FinanceReceiptStatus = Schema.Schema.Type<
  typeof FinanceReceiptStatus
>;

export const FinanceReceiptAttachmentInput = Schema.Struct({
  fileName: Schema.NonEmptyString,
  uploadId: Schema.NonEmptyString,
});
export type FinanceReceiptAttachmentInput = Schema.Schema.Type<
  typeof FinanceReceiptAttachmentInput
>;

export const FinanceReceiptFields = Schema.Struct({
  alcoholAmount: FinanceReceiptMinorUnitAmount,
  depositAmount: FinanceReceiptMinorUnitAmount,
  hasAlcohol: Schema.Boolean,
  hasDeposit: Schema.Boolean,
  purchaseCountry: Schema.NonEmptyString,
  receiptDate: FinanceReceiptCalendarDate,
  taxAmount: FinanceReceiptMinorUnitAmount,
  totalAmount: FinanceReceiptPositiveMinorUnitAmount,
});

const financeReceiptAmountsAreConsistent = Schema.makeFilter(
  (fields: Schema.Schema.Type<typeof FinanceReceiptFields>) =>
    validateFinanceReceiptAmounts(fields) === null,
  {
    message:
      'The receipt amounts do not match the selected alcohol and deposit details or the total.',
  },
);

export const FinanceReceiptFieldsInput = FinanceReceiptFields.check(
  financeReceiptAmountsAreConsistent,
);
export type FinanceReceiptFieldsInput = Schema.Schema.Type<
  typeof FinanceReceiptFieldsInput
>;

export const FinanceReceiptBaseRecord = Schema.Struct({
  alcoholAmount: FinanceReceiptMinorUnitAmount,
  attachmentFileName: Schema.NonEmptyString,
  attachmentMimeType: Schema.NonEmptyString,
  attachmentStorageKey: Schema.NullOr(Schema.NonEmptyString),
  createdAt: Schema.NonEmptyString,
  currency: Tenant.fields.currency,
  depositAmount: FinanceReceiptMinorUnitAmount,
  eventId: Schema.NonEmptyString,
  hasAlcohol: Schema.Boolean,
  hasDeposit: Schema.Boolean,
  id: Schema.NonEmptyString,
  previewImageUrl: Schema.NullOr(Schema.NonEmptyString),
  purchaseCountry: Schema.NonEmptyString,
  receiptDate: FinanceReceiptCalendarDate,
  refundedAt: Schema.NullOr(Schema.NonEmptyString),
  refundTransactionId: Schema.NullOr(Schema.NonEmptyString),
  rejectionReason: Schema.NullOr(Schema.String),
  reviewedAt: Schema.NullOr(Schema.NonEmptyString),
  status: FinanceReceiptStatus,
  submittedByUserId: Schema.NonEmptyString,
  submittedTotalAmount: Schema.NullOr(FinanceReceiptPositiveMinorUnitAmount),
  taxAmount: FinanceReceiptMinorUnitAmount,
  totalAmount: FinanceReceiptPositiveMinorUnitAmount,
  updatedAt: Schema.NonEmptyString,
});
export type FinanceReceiptBaseRecord = Schema.Schema.Type<
  typeof FinanceReceiptBaseRecord
>;
const FinanceReceiptIdRecord = pickStruct(FinanceReceiptBaseRecord, ['id']);
const FinanceReceiptReviewRecord = pickStruct(FinanceReceiptBaseRecord, [
  'id',
  'status',
]);

export const FinanceReceiptWithSubmitterRecord = extendStruct(
  FinanceReceiptBaseRecord,
  Schema.Struct({
    submittedByEmail: Schema.NonEmptyString,
    submittedByFirstName: Schema.NonEmptyString,
    submittedByLastName: Schema.NonEmptyString,
  }),
);
export type FinanceReceiptWithSubmitterRecord = Schema.Schema.Type<
  typeof FinanceReceiptWithSubmitterRecord
>;

export const FinanceReceiptWithEventRecord = extendStruct(
  FinanceReceiptBaseRecord,
  Schema.Struct({
    eventStart: Schema.NonEmptyString,
    eventTitle: Schema.NonEmptyString,
    reviewedByFirstName: Schema.NullOr(Schema.String),
    reviewedByLastName: Schema.NullOr(Schema.String),
  }),
);
export type FinanceReceiptWithEventRecord = Schema.Schema.Type<
  typeof FinanceReceiptWithEventRecord
>;

export const FinanceReceiptForApprovalRecord = extendStruct(
  FinanceReceiptWithSubmitterRecord,
  Schema.Struct({
    eventStart: Schema.NonEmptyString,
    eventTitle: Schema.NonEmptyString,
    receiptEvidenceAvailable: Schema.Boolean,
    selfApprovalBlocked: Schema.Boolean,
  }),
);
export type FinanceReceiptForApprovalRecord = Schema.Schema.Type<
  typeof FinanceReceiptForApprovalRecord
>;

export const FinanceReceiptPendingGroupRecord = Schema.Struct({
  eventId: Schema.NonEmptyString,
  eventStart: Schema.NonEmptyString,
  eventTitle: Schema.NonEmptyString,
  receipts: Schema.Array(FinanceReceiptWithSubmitterRecord),
});
export type FinanceReceiptPendingGroupRecord = Schema.Schema.Type<
  typeof FinanceReceiptPendingGroupRecord
>;

export const FinanceReceiptRefundableRecord = extendStruct(
  FinanceReceiptWithSubmitterRecord,
  Schema.Struct({
    eventStart: Schema.NonEmptyString,
    eventTitle: Schema.NonEmptyString,
    recipientIban: Schema.NullOr(CanonicalIban),
    recipientPaypalEmail: Schema.NullOr(CanonicalEmailAddress),
  }),
);
export type FinanceReceiptRefundableRecord = Schema.Schema.Type<
  typeof FinanceReceiptRefundableRecord
>;

export const FinanceReceiptRefundGroupRecord = Schema.Struct({
  currency: Tenant.fields.currency,
  payout: Schema.Struct({
    iban: Schema.NullOr(CanonicalIban),
    paypalEmail: Schema.NullOr(CanonicalEmailAddress),
  }),
  receipts: Schema.Array(FinanceReceiptRefundableRecord),
  submittedByEmail: Schema.NonEmptyString,
  submittedByFirstName: Schema.NonEmptyString,
  submittedByLastName: Schema.NonEmptyString,
  submittedByUserId: Schema.NonEmptyString,
  totalAmount: Schema.Number,
});
export type FinanceReceiptRefundGroupRecord = Schema.Schema.Type<
  typeof FinanceReceiptRefundGroupRecord
>;

export const FinanceReceiptCreateRefundInput = Schema.Union([
  Schema.Struct({
    payoutReference: CanonicalIban,
    payoutType: Schema.Literal('iban'),
    receiptIds: Schema.NonEmptyArray(Schema.NonEmptyString).check(
      Schema.isMaxLength(maximumFinanceReimbursementReceiptCount),
    ),
  }),
  Schema.Struct({
    payoutReference: CanonicalEmailAddress,
    payoutType: Schema.Literal('paypal'),
    receiptIds: Schema.NonEmptyArray(Schema.NonEmptyString).check(
      Schema.isMaxLength(maximumFinanceReimbursementReceiptCount),
    ),
  }),
]);

export const FinanceReceiptsByEvent = asRpcQuery(
  Rpc.make('finance.receipts.byEvent', {
    error: FinanceRpcError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
    }),
    success: Schema.Array(FinanceReceiptWithSubmitterRecord),
  }),
);

export const FinanceReceiptsCreateRefund = asRpcMutation(
  Rpc.make('finance.receipts.createRefund', {
    error: FinanceRpcError,
    payload: FinanceReceiptCreateRefundInput,
    success: Schema.Struct({
      receiptCount: Schema.Number,
      totalAmount: Schema.Number,
      transactionId: Schema.NonEmptyString,
    }),
  }),
);

export const FinanceReceiptsFindOneForApproval = asRpcQuery(
  Rpc.make('finance.receipts.findOneForApproval', {
    error: FinanceRpcError,
    payload: Schema.Struct({
      id: Schema.NonEmptyString,
    }),
    success: FinanceReceiptForApprovalRecord,
  }),
);

export const FinanceReceiptsMy = asRpcQuery(
  Rpc.make('finance.receipts.my', {
    error: FinanceRpcError,
    payload: Schema.Void,
    success: Schema.Array(FinanceReceiptWithEventRecord),
  }),
);

export const FinanceReceiptsPendingApprovalGrouped = asRpcQuery(
  Rpc.make('finance.receipts.pendingApprovalGrouped', {
    error: FinanceRpcError,
    payload: Schema.Void,
    success: Schema.Array(FinanceReceiptPendingGroupRecord),
  }),
);

export const FinanceReceiptsRefundableGroupedByRecipient = asRpcQuery(
  Rpc.make('finance.receipts.refundableGroupedByRecipient', {
    error: FinanceRpcError,
    payload: Schema.Void,
    success: Schema.Array(FinanceReceiptRefundGroupRecord),
  }),
);

export const FinanceReceiptsReview = asRpcMutation(
  Rpc.make('finance.receipts.review', {
    error: FinanceRpcError,
    payload: Schema.Struct({
      ...FinanceReceiptFields.fields,
      id: Schema.NonEmptyString,
      rejectionReason: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
      status: literalUnion('approved', 'rejected'),
    }).check(financeReceiptAmountsAreConsistent),
    success: FinanceReceiptReviewRecord,
  }),
);

export const FinanceReceiptsSubmit = asRpcMutation(
  Rpc.make('finance.receipts.submit', {
    error: FinanceRpcError,
    payload: Schema.Struct({
      attachment: FinanceReceiptAttachmentInput,
      eventId: Schema.NonEmptyString,
      fields: FinanceReceiptFieldsInput,
    }),
    success: FinanceReceiptIdRecord,
  }),
);

const FinanceReceiptMediaError = Schema.Union([
  RpcBadRequestError,
  ReceiptMediaBadRequestError,
  ReceiptMediaInternalError,
  ReceiptMediaServiceUnavailableError,
  FinanceResourceNotFoundError,
  RpcForbiddenError,
  RpcUnauthorizedError,
]);

export const FinanceReceiptMediaCreateUpload = asRpcMutation(
  Rpc.make('finance.receiptMedia.createUpload', {
    error: FinanceReceiptMediaError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
      fileName: Schema.NonEmptyString,
      mimeType: Schema.NonEmptyString,
      sizeBytes: positiveNumber,
    }),
    success: Schema.Struct({
      expiresAt: Schema.NonEmptyString,
      fields: Schema.Record(Schema.String, Schema.String),
      uploadId: Schema.NonEmptyString,
      url: Schema.NonEmptyString,
    }),
  }),
);

export const FinanceReceiptMediaFinalizeUpload = asRpcMutation(
  Rpc.make('finance.receiptMedia.finalizeUpload', {
    error: FinanceReceiptMediaError,
    payload: Schema.Struct({
      uploadId: Schema.NonEmptyString,
    }),
    success: Schema.Struct({
      fileName: Schema.NonEmptyString,
      mimeType: Schema.NonEmptyString,
      sizeBytes: positiveNumber,
      uploadId: Schema.NonEmptyString,
    }),
  }),
);

export const FinanceTransactionRecord = Schema.Struct({
  amount: Schema.Number,
  appFee: Schema.NullOr(Schema.Number),
  comment: Schema.NullOr(Schema.String),
  createdAt: Schema.NonEmptyString,
  currency: Tenant.fields.currency,
  id: Schema.NonEmptyString,
  method: literalUnion('cash', 'paypal', 'stripe', 'transfer'),
  status: literalUnion('cancelled', 'pending', 'successful'),
  stripeFee: Schema.NullOr(Schema.Number),
});
export type FinanceTransactionRecord = Schema.Schema.Type<
  typeof FinanceTransactionRecord
>;

export const FinanceTransactionPageInput = Schema.Struct({
  limit: PageLimit,
  offset: PageOffset,
});

export const FinanceTransactionsFindMany = asRpcQuery(
  Rpc.make('finance.transactions.findMany', {
    error: FinanceRpcError,
    payload: FinanceTransactionPageInput,
    success: Schema.Struct({
      data: Schema.Array(FinanceTransactionRecord),
      total: Schema.Number,
    }),
  }),
);

const FinanceMoneyTotal = Schema.Struct({
  amount: Schema.Number,
  count: Schema.Number,
});

/**
 * Money movements of one event in minor currency units. Amounts are positive;
 * only `netAmount` can be negative.
 */
export const FinanceEventMoneySummary = Schema.Struct({
  applicationFees: Schema.Struct({
    charged: Schema.Number,
    returned: Schema.Number,
  }),
  collected: FinanceMoneyTotal,
  currency: Tenant.fields.currency,
  /** Collected minus fees and refunds that are already known. */
  netAmount: Schema.Number,
  /** Completed payments whose provider fees are not recorded yet. */
  paymentsWithPendingFees: Schema.Number,
  pendingPayments: FinanceMoneyTotal,
  pendingRefunds: FinanceMoneyTotal,
  receipts: Schema.Struct({
    approved: FinanceMoneyTotal,
    reimbursed: FinanceMoneyTotal,
    submitted: FinanceMoneyTotal,
  }),
  refunds: FinanceMoneyTotal,
  stripeFees: Schema.Number,
});
export type FinanceEventMoneySummary = Schema.Schema.Type<
  typeof FinanceEventMoneySummary
>;

export const FinanceTransactionsSummaryByEvent = asRpcQuery(
  Rpc.make('finance.transactions.summaryByEvent', {
    error: FinanceRpcError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
    }),
    success: FinanceEventMoneySummary,
  }),
);

/**
 * The four budget totals of one event for its organizers, in minor currency
 * units. Aggregates only: no receipts, transactions or registration answers.
 */
export const FinanceEventBudget = Schema.Struct({
  actualCosts: Schema.Struct({
    /** Part of `total` that is still awaiting review. */
    awaitingReview: Schema.Number,
    /** Submitted, approved and reimbursed receipts, each counted once. */
    total: Schema.Number,
  }),
  /** Completed payments for this event minus completed refunds to attendees. */
  actualIncome: Schema.Number,
  currency: Tenant.fields.currency,
  expectedCosts: Schema.Struct({
    /** Null when the estimate cannot be computed. */
    amount: Schema.NullOr(Schema.Number),
    /** Average receipt costs of the runs used. Null without history. */
    averageCost: Schema.NullOr(Schema.Number),
    /** Average confirmed people (guests included) of the runs used. */
    averageHeadcount: Schema.NullOr(Schema.Number),
    /** Places across all options of this event. */
    capacity: Schema.Number,
    /** Completed earlier runs of the same template used, at most three. */
    sampleSize: Schema.Number,
    unavailableReason: Schema.NullOr(
      Schema.Literals(['noConfirmedPeople', 'noHistory']),
    ),
  }),
  /** Participant places times their price; organizer places add nothing. */
  expectedIncome: Schema.Number,
});
export type FinanceEventBudget = Schema.Schema.Type<typeof FinanceEventBudget>;

export const FinanceEventsBudget = asRpcQuery(
  Rpc.make('finance.events.budget', {
    error: FinanceRpcError,
    payload: Schema.Struct({
      eventId: Schema.NonEmptyString,
    }),
    success: FinanceEventBudget,
  }),
);

export class FinanceRpcs extends RpcGroup.make(
  FinanceReceiptMediaCreateUpload,
  FinanceReceiptMediaFinalizeUpload,
  FinanceReceiptsByEvent,
  FinanceReceiptsCreateRefund,
  FinanceReceiptsFindOneForApproval,
  FinanceReceiptsMy,
  FinanceReceiptsPendingApprovalGrouped,
  FinanceReceiptsRefundableGroupedByRecipient,
  FinanceReceiptsReview,
  FinanceReceiptsSubmit,
  FinanceTransactionsFindMany,
  FinanceTransactionsSummaryByEvent,
  FinanceEventsBudget,
) {}
