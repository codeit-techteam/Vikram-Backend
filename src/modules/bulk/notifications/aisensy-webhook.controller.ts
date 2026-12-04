import {
  Controller,
  Headers,
  HttpCode,
  Post,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';
import { ApiExcludeController } from '@nestjs/swagger';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../../../common/decorators/public.decorator';
import { parseAisensyStatusCallback } from './aisensy-webhook.parser';
import { BulkNotificationService } from './bulk-notification.service';

@ApiExcludeController()
@Controller({ version: '1', path: 'bulk/notifications/aisensy' })
export class AisensyWebhookController {
  constructor(
    private readonly configService: ConfigService,
    private readonly notifications: BulkNotificationService,
  ) {}

  @Post('webhook')
  @Public()
  @HttpCode(200)
  async webhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-aisensy-webhook-secret') headerSecret?: string,
    @Query('token') queryToken?: string,
  ): Promise<{ success: boolean; message: string }> {
    this.assertSecret(headerSecret, queryToken);
    const body = parseJsonBody(req.rawBody);
    const parsed = parseAisensyStatusCallback(body);
    if (!parsed.providerMessageId || !parsed.status) {
      return {
        success: true,
        message: 'Callback ignored. No recognised message id or status.',
      };
    }
    const result = await this.notifications.applyProviderStatus({
      providerMessageId: parsed.providerMessageId,
      status: parsed.status,
      failureReason: parsed.failureReason,
    });
    return {
      success: true,
      message:
        result === 'updated'
          ? 'Delivery status updated from provider callback'
          : result === 'not_found'
            ? 'No matching notification for this provider message'
            : 'Callback ignored because a later status is already recorded',
    };
  }

  private assertSecret(headerSecret?: string, queryToken?: string): void {
    const expected = (
      this.configService.get<string>('aisensy.webhookSecret', '') ?? ''
    ).trim();
    if (!expected) {
      throw new UnauthorizedException(
        'AiSensy delivery callbacks are not configured',
      );
    }
    const provided = (headerSecret ?? queryToken ?? '').trim();
    if (!safeEqual(provided, expected)) {
      throw new UnauthorizedException('Invalid AiSensy webhook secret');
    }
  }
}

function safeEqual(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function parseJsonBody(raw: Buffer | undefined): unknown {
  if (!raw || raw.length === 0) return null;
  try {
    return JSON.parse(raw.toString('utf8')) as unknown;
  } catch {
    return null;
  }
}
