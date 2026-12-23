import { Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { pushInput, uuid } from '@fip/core';
import { z } from 'zod';
import { Auth, Staff, type StaffAuth } from '../common/auth';
import { Filters, Input } from '../common/zod';
import { SyncService } from './sync.service';

const pullQuery = z.object({ deviceId: uuid, cursor: z.string().max(20_000).optional() });

@ApiTags('Sync')
@Controller('sync')
export class SyncController {
  constructor(@Inject(SyncService) private readonly sync: SyncService) {}

  @Staff('inspect')
  @Get('pull')
  pull(@Auth() auth: StaffAuth, @Filters(pullQuery) query: z.infer<typeof pullQuery>) {
    return this.sync.pull(auth, query.deviceId, query.cursor);
  }

  /** Works in read-only mode too: a late payment must never strand finished work on a phone. */
  @Staff('inspect', { whileReadOnly: true })
  @Post('push')
  @HttpCode(200)
  push(@Auth() auth: StaffAuth, @Input(pushInput) body: z.infer<typeof pushInput>) {
    return this.sync.push(auth, body);
  }
}
