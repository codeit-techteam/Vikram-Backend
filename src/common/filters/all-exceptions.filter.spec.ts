jest.mock('../../../generated/prisma/client', () => {
  class PrismaClientKnownRequestError extends Error {
    code: string;
    clientVersion: string;
    constructor(
      message: string,
      { code, clientVersion }: { code: string; clientVersion: string },
    ) {
      super(message);
      this.code = code;
      this.clientVersion = clientVersion;
    }
  }
  class PrismaClientValidationError extends Error {}
  return {
    Prisma: {
      PrismaClientKnownRequestError,
      PrismaClientValidationError,
    },
  };
});

import { HttpStatus } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { AllExceptionsFilter } from './all-exceptions.filter';

function createHost(url = '/api/v1/hub/dispatch') {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  return {
    host: {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({ url, method: 'POST' }),
      }),
    },
    status,
    json,
  };
}

describe('AllExceptionsFilter', () => {
  const filter = new AllExceptionsFilter();

  it('maps unique constraint failures to 409 instead of a database outage', () => {
    const { host, status, json } = createHost();
    const error = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed on the fields: (`vehicle_id`)',
      { code: 'P2002', clientVersion: '7.9.1' },
    );

    filter.catch(error, host as never);

    expect(status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 409,
        message: 'Vehicle, driver or order is no longer available.',
      }),
    );
  });

  it('keeps genuine database connectivity failures as 503', () => {
    const { host, status, json } = createHost();
    const error = Object.assign(new Error("Can't reach database server"), {
      code: 'P1001',
    });

    filter.catch(error, host as never);

    expect(status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 503,
      }),
    );
  });
});
