import { HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { lastValueFrom, Subject } from 'rxjs';
import { TorrentAdmissionInterceptor, TorrentBudgets } from '../../src/torrent/torrent-security';

it.each(['before subscription', 'mid-upload', 'after body', 'success', 'failure'])(
  'protects the admission slot and removes listeners: %s',
  async (scenario) => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const received = new Promise<[IncomingMessage, ServerResponse]>((resolve) => {
      server.once('request', (req, res) => resolve([req, res]));
    });
    const client = request({
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      method: 'POST',
      headers: { 'Content-Length': 2 },
    });
    client.on('error', () => undefined);
    const status = new Promise<number | undefined>((resolve) => {
      client.once('response', (res) => {
        res.resume();
        resolve(res.statusCode);
      });
    });
    const work = new Subject<number>();
    try {
      client.write('a');
      const [req, res] = await received;
      const closed = new Promise<void>((resolve) => req.once('close', resolve));
      const disconnected = new Promise<void>((resolve) => res.once('close', resolve));
      req.resume();
      Object.assign(req, { user: { id: 'owner' } });
      const context = new ExecutionContextHost([req, res]);
      const reflector = new Reflector();
      jest.spyOn(reflector, 'get').mockReturnValue('resolve');
      const budgets = new TorrentBudgets();
      const released = jest.fn();
      jest.spyOn(budgets, 'acquire').mockReturnValue(released);
      const interceptor = new TorrentAdmissionInterceptor(reflector, budgets);
      const handle = jest.fn(() => work);
      const operation = interceptor.intercept(context, { handle });
      const early = scenario === 'before subscription';
      const incomplete = early || scenario === 'mid-upload';
      if (early) {
        client.destroy();
        await closed;
      }
      const result = lastValueFrom<unknown>(operation).catch((error: unknown) => {
        if (error instanceof HttpException) return error.getStatus();
        return error;
      });
      if (!early) {
        expect(req.listenerCount('close')).toBe(2);
        if (incomplete) client.destroy();
        else client.end('b');
        await closed;
      }
      expect(req.complete).toBe(!incomplete);
      expect(handle).toHaveBeenCalledTimes(early ? 0 : 1);
      if (!incomplete) {
        if (scenario === 'after body') {
          client.destroy();
          await disconnected;
        }
        expect(released).not.toHaveBeenCalled();
        if (scenario === 'failure') work.error(new HttpException('failed', 503));
        else {
          work.next(200);
          work.complete();
        }
      }
      const outcome = await result;
      expect(outcome).toBe(incomplete ? 408 : scenario === 'failure' ? 503 : 200);
      expect(released).toHaveBeenCalledTimes(1);
      expect(req.listenerCount('close')).toBe(0);
      if (!incomplete && scenario !== 'after body') {
        res.writeHead(Number(outcome)).end();
        expect(await status).toBe(scenario === 'failure' ? 503 : 200);
      }
    } finally {
      work.complete();
      client.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
