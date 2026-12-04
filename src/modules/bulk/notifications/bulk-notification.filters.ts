import {
  BulkNotificationChannel,
  BulkNotificationStatus,
  Prisma,
} from '../../../../generated/prisma/client';

export function whatsappEnquiryFilter(
  whatsappStatus?: string,
): Prisma.BulkEnquiryWhereInput['notifications'] {
  if (whatsappStatus === 'pending') {
    return {
      some: {
        channel: BulkNotificationChannel.WHATSAPP,
        status: {
          in: [
            BulkNotificationStatus.PENDING,
            BulkNotificationStatus.PROCESSING,
            BulkNotificationStatus.RETRYING,
          ],
        },
      },
    };
  }
  if (whatsappStatus === 'failed') {
    return {
      some: {
        channel: BulkNotificationChannel.WHATSAPP,
        status: BulkNotificationStatus.FAILED,
        NOT: { failureCode: 'SUPERSEDED' },
      },
    };
  }
  return undefined;
}

export function bulkListOrderBy(
  sortBy?: string,
  sortOrder?: string,
): Prisma.BulkEnquiryOrderByWithRelationInput {
  const direction = sortOrder === 'asc' ? 'asc' : 'desc';
  if (sortBy === 'enquiryNumber') return { enquiryNumber: direction };
  if (sortBy === 'status') return { status: direction };
  return { createdAt: direction };
}
