import { Controller, Get, Header } from '@nestjs/common';

@Controller('health')
export class HealthController {
  @Get()
  check() {
    return { status: 'ok' };
  }

  @Get('ready')
  @Header('Cache-Control', 'no-store')
  ready() {
    return { status: 'ready', features: { torrent: this.torrentReady() } };
  }

  // Existing clients use this response to identify local-only playback.
  @Get('ready/torrent')
  @Header('Cache-Control', 'no-store')
  torrentReady() {
    return { status: 'disabled' };
  }
}
