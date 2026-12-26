import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ExternalArtworkService } from './external-artwork.service';

@Controller('media/artwork')
export class ExternalArtworkController {
  constructor(private readonly artwork: ExternalArtworkService) {}

  @Get('poster')
  async getPoster(
    @Query('url') source: unknown,
    @Query('width') width: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const poster = await this.artwork.getPoster(typeof source === 'string' ? source : '', width);
    this.sendVariant(poster, response);
  }

  @Get('backdrop')
  async getBackdrop(
    @Query('url') source: unknown,
    @Query('width') width: unknown,
    @Res() response: Response,
  ): Promise<void> {
    const backdrop = await this.artwork.getBackdrop(
      typeof source === 'string' ? source : '',
      width,
    );
    this.sendVariant(backdrop, response);
  }

  private sendVariant(bytes: Buffer, response: Response): void {
    response.set({
      'Cache-Control': 'public, max-age=3600',
      'Content-Type': 'image/webp',
      'X-Content-Type-Options': 'nosniff',
    });
    response.send(bytes);
  }

  @Get('external')
  async getArtwork(@Query('url') source: unknown, @Res() response: Response): Promise<void> {
    const disconnect = new AbortController();
    const onClose = () => disconnect.abort();
    response.once('close', onClose);
    try {
      const { bytes, contentType } = await this.artwork.getOriginal(
        typeof source === 'string' ? source : '',
        disconnect.signal,
      );
      if (response.destroyed) return;
      response.set({
        'Cache-Control': 'public, max-age=3600',
        'Content-Type': contentType,
        'X-Content-Type-Options': 'nosniff',
      });
      response.send(bytes);
    } catch (error) {
      if (!response.destroyed) throw error;
    } finally {
      response.off('close', onClose);
    }
  }
}
