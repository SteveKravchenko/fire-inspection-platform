import { Controller, Get, HttpCode, Inject, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import { MAX_FILE_BYTES, presignInput } from '@fip/core';
import express, { type Response } from 'express';
import type { z } from 'zod';
import { Auth, Public, Staff, type AppRequest, type StaffAuth } from '../common/auth';
import { forbidden, invalid, notFound } from '../common/errors';
import { Id, Input } from '../common/zod';
import { ReportService } from '../reports/report.service';
import { FileService } from './file.service';
import { LocalStorage, Storage } from './storage';

const raw = express.raw({ type: () => true, limit: MAX_FILE_BYTES });

@ApiTags('Files')
@Controller()
export class FileController {
  constructor(
    @Inject(FileService) private readonly files: FileService,
    @Inject(Storage) private readonly storage: Storage,
    @Inject(ReportService) private readonly reports: ReportService,
  ) {}

  @Staff(undefined, { whileReadOnly: true })
  @Post('files/presign')
  @HttpCode(200)
  presign(@Auth() auth: StaffAuth, @Input(presignInput) body: z.infer<typeof presignInput>) {
    return this.files.presign(auth.companyId, body);
  }

  @Staff(undefined, { whileReadOnly: true })
  @Post('files/:id/complete')
  @HttpCode(204)
  async complete(@Auth() auth: StaffAuth, @Id() id: string) {
    await this.files.complete(auth.companyId, id);
    await this.reports.requestForFile(auth.companyId, id);
  }

  /** Stands in for S3 when files are kept on local disk. The signature in the link is the permission. */
  @Public()
  @Put('blobs')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async upload(
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
    @Query() query: Record<string, unknown>,
  ) {
    if (!(this.storage instanceof LocalStorage)) throw notFound('File');
    const allowed = this.storage.verify('PUT', query);
    if (!allowed) throw forbidden('This upload link has expired');
    await new Promise<void>((done, fail) =>
      raw(req, res, (error?: unknown) => (error ? fail(error as Error) : done())),
    );
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length !== allowed.size)
      throw invalid('The file is not the size that was announced');
    await this.storage.put(allowed.key, body);
  }

  @Public()
  @Get('blobs')
  @ApiExcludeEndpoint()
  async download(@Res() res: Response, @Query() query: Record<string, unknown>) {
    if (!(this.storage instanceof LocalStorage)) throw notFound('File');
    const allowed = this.storage.verify('GET', query);
    if (!allowed) throw forbidden('This link has expired');
    res
      .type(allowed.type)
      .setHeader('Cache-Control', 'private, max-age=600')
      .setHeader('Content-Disposition', 'inline');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.send(await this.storage.get(allowed.key));
  }
}
