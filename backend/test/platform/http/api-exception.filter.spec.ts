import type { ArgumentsHost } from '@nestjs/common';
import { ServiceUnavailableException } from '@nestjs/common';
import { ApiExceptionFilter } from '../../../src/platform/http/api-error/api-exception/api-exception.filter';
import type { AppLogger } from '../../../src/platform/logging/app-logger';

describe('ApiExceptionFilter', () => {
  it.each([
    { headersSent: true, destroyed: false, writableEnded: false },
    { headersSent: true, destroyed: false, writableEnded: true },
    { headersSent: false, destroyed: true, writableEnded: false },
  ])('does not send JSON after a stream fails with %j', (state) => {
    const logUnexpectedError = jest.fn();
    const response = { ...state, status: jest.fn(), destroy: jest.fn() };
    const host = {
      switchToHttp: () => ({ getResponse: () => response }),
    } as unknown as ArgumentsHost;

    new ApiExceptionFilter({ logUnexpectedError } as unknown as AppLogger).catch(
      new Error('stream failed'),
      host,
    );

    expect(response.status).not.toHaveBeenCalled();
    expect(response.destroy).toHaveBeenCalledTimes(state.destroyed || state.writableEnded ? 0 : 1);
    expect(logUnexpectedError).toHaveBeenCalledTimes(1);
  });

  it('serializes service unavailability into the public 503 error envelope', () => {
    const logUnexpectedError = jest.fn();
    const logger = {
      logUnexpectedError,
    } as unknown as AppLogger;
    const status = jest.fn().mockReturnThis();
    const json = jest.fn();
    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status, json }),
      }),
    } as unknown as ArgumentsHost;
    const filter = new ApiExceptionFilter(logger);

    filter.catch(
      new ServiceUnavailableException('Media providers are temporarily unavailable'),
      host,
    );

    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'Media providers are temporarily unavailable',
      },
    });
    expect(logUnexpectedError).not.toHaveBeenCalled();
  });

  it.each([
    ['entity.too.large', 413, 'PAYLOAD_TOO_LARGE', 'Payload too large'],
    ['entity.parse.failed', 400, 'VALIDATION_FAILED', 'Invalid request body'],
  ])(
    'normalizes body parser errors without logging or exposing parser details',
    (type, code, errorCode, message) => {
      const logUnexpectedError = jest.fn();
      const status = jest.fn().mockReturnThis();
      const json = jest.fn();
      const host = {
        switchToHttp: () => ({ getResponse: () => ({ status, json }) }),
      } as unknown as ArgumentsHost;
      const filter = new ApiExceptionFilter({ logUnexpectedError } as unknown as AppLogger);

      filter.catch({ type, message: 'private parser details', body: 'private content' }, host);

      expect(status).toHaveBeenCalledWith(code);
      expect(json).toHaveBeenCalledWith({ error: { code: errorCode, message } });
      expect(logUnexpectedError).not.toHaveBeenCalled();
    },
  );
});
