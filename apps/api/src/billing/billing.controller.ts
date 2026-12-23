import { Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { checkoutInput } from '@fip/core';
import type { z } from 'zod';
import { Auth, Public, Staff, type AppRequest, type StaffAuth } from '../common/auth';
import { Input } from '../common/zod';
import { BillingService } from './billing.service';

@ApiTags('Billing')
@Controller()
export class BillingController {
  constructor(@Inject(BillingService) private readonly billing: BillingService) {}

  @Staff('manage_billing', { whileReadOnly: true })
  @Post('billing/checkout-session')
  @HttpCode(200)
  checkout(@Auth() auth: StaffAuth, @Input(checkoutInput) body: z.infer<typeof checkoutInput>) {
    return this.billing.checkout(auth, body.plan, body.interval);
  }

  @Staff('manage_billing', { whileReadOnly: true })
  @Post('billing/portal-session')
  @HttpCode(200)
  portal(@Auth() auth: StaffAuth) {
    return this.billing.portal(auth);
  }

  @Public()
  @Post('webhooks/stripe')
  @HttpCode(200)
  async webhook(@Req() req: AppRequest) {
    await this.billing.receive(req.rawBody, req.headers['stripe-signature'] as string | undefined);
    return { received: true };
  }
}
