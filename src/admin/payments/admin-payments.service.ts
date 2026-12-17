import { Injectable } from '@nestjs/common';
import { PaymentsService } from '../../modules/payments/payments.service';
import type {
  AdminCreatePaymentRefundDto,
  AdminPaymentsQueryDto,
} from './dto/admin-payments.dto';

@Injectable()
export class AdminPaymentsService {
  constructor(private readonly paymentsService: PaymentsService) {}

  list(query: AdminPaymentsQueryDto) {
    return this.paymentsService.listAdminPayments(query);
  }

  getById(id: string) {
    return this.paymentsService.getAdminPaymentDetail(id);
  }

  reconcile(id: string) {
    return this.paymentsService.reconcileAdminPayment(id);
  }

  refund(id: string, dto: AdminCreatePaymentRefundDto, adminId?: string) {
    return this.paymentsService.refundCapturedPayment({
      paymentId: id,
      amountPaise: dto.amountPaise,
      reason: dto.reason,
      idempotencyKey: dto.idempotencyKey,
      initiatedBy: adminId ?? null,
    });
  }
}
