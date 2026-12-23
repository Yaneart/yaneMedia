import { type INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import { AuthRepository } from '../../src/auth/auth.repository';
import { AdminGuard } from '../../src/auth/guards/admin.guard';
import { CsrfGuard } from '../../src/auth/guards/csrf.guard';
import { SessionGuard } from '../../src/auth/guards/session.guard';
import { SESSION_COOKIE_NAME } from '../../src/auth/session-cookie';
import {
  AdminModerationController,
  AdminWorkspaceController,
  ModerationInboxController,
  ReportsController,
} from '../../src/moderation/moderation.controller';
import { ModerationWorkspaceRepository } from '../../src/moderation/moderation-workspace.repository';
import { ModerationService } from '../../src/moderation/moderation.service';
import {
  AdminProfileChangeRequestsController,
  ProfileChangeRequestsController,
} from '../../src/moderation/profile-change-requests.controller';
import { ProfileChangeRequestsRepository } from '../../src/moderation/profile-change-requests.repository';
import { StrictReportTargetGuard } from '../../src/moderation/strict-report-target.guard';
import { ApiExceptionFilter } from '../../src/platform/http/api-error/api-exception/api-exception.filter';
import { ApiResponseInterceptor } from '../../src/platform/http/api-response/api-response.interceptor';
import type { AppLogger } from '../../src/platform/logging/app-logger';
import {
  StrictBodyFieldsGuard,
  StrictQueryFieldsGuard,
} from '../../src/platform/http/strict-body-fields.guard';

describe('moderation HTTP contract', () => {
  let app: INestApplication;
  let baseUrl: string;
  const token = 'a'.repeat(43);
  const reviewId = 'review_00000000-0000-4000-8000-000000000001';
  const commentId = 'comment_00000000-0000-4000-8000-000000000001';
  const reportId = 'report_00000000-0000-4000-8000-000000000001';
  const user = {
    id: '93ea2794-e805-4f60-b14f-2005d2c61804',
    displayName: 'Артём',
    email: 'artem@example.com',
    createdAt: new Date('2026-09-05T10:00:00.000Z'),
    role: 'user' as 'user' | 'admin',
  };
  const createReport = jest.fn();
  const listReports = jest.fn();
  const setReviewVisibility = jest.fn();
  const setCommentVisibility = jest.fn();
  const decideReport = jest.fn();
  const hideAndResolve = jest.fn();
  const setPostingRestriction = jest.fn();
  const setAccountBan = jest.fn();
  const createProfileChangeRequest = jest.fn();
  const decideProfileIdentity = jest.fn();
  const searchUsers = jest.fn().mockResolvedValue([]);
  const getInbox = jest.fn().mockResolvedValue({ events: [], reports: [] });
  const findUserBySessionHash = jest.fn();
  const deleteExpiredByTokenHash = jest.fn();

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot({ throttlers: [{ limit: 100, ttl: 60_000 }] })],
      controllers: [
        ReportsController,
        AdminModerationController,
        AdminWorkspaceController,
        ModerationInboxController,
        ProfileChangeRequestsController,
        AdminProfileChangeRequestsController,
      ],
      providers: [
        SessionGuard,
        CsrfGuard,
        AdminGuard,
        { provide: ThrottlerGuard, useValue: { canActivate: () => true } },
        StrictBodyFieldsGuard,
        StrictQueryFieldsGuard,
        StrictReportTargetGuard,
        {
          provide: ModerationService,
          useValue: {
            createReport,
            listReports,
            setReviewVisibility,
            setCommentVisibility,
            decideReport,
            hideAndResolve,
          },
        },
        {
          provide: ModerationWorkspaceRepository,
          useValue: { setPostingRestriction, setAccountBan, searchUsers, getInbox },
        },
        {
          provide: ProfileChangeRequestsRepository,
          useValue: {
            create: createProfileChangeRequest,
            decide: decideProfileIdentity,
            listOpen: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: AuthRepository,
          useValue: { findUserBySessionHash, deleteExpiredByTokenHash },
        },
        {
          provide: ConfigService,
          useValue: new ConfigService({ FRONTEND_ORIGIN: 'http://localhost:5173' }),
        },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
    app.useGlobalInterceptors(new ApiResponseInterceptor());
    app.useGlobalFilters(
      new ApiExceptionFilter({ logUnexpectedError: jest.fn() } as unknown as AppLogger),
    );
    await app.listen(0, '127.0.0.1');
    baseUrl = `${await app.getUrl()}/api/v1`;
  });

  beforeEach(() => {
    createReport.mockReset().mockResolvedValue({
      reportId,
      status: 'received',
      createdAt: '2026-10-13T10:00:00.000Z',
    });
    listReports.mockReset().mockResolvedValue({ items: [], nextCursor: null });
    setReviewVisibility.mockReset().mockResolvedValue(undefined);
    setCommentVisibility.mockReset().mockResolvedValue(undefined);
    decideReport.mockReset().mockResolvedValue(undefined);
    findUserBySessionHash.mockReset().mockResolvedValue({ ...user, role: 'user' });
    deleteExpiredByTokenHash.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => app?.close());

  const headers = () => ({
    Cookie: `${SESSION_COOKIE_NAME}=${token}`,
    'Content-Type': 'application/json',
    'X-YaneMedia-CSRF': '1',
  });

  it('requires an administrator and CSRF and validates both ban decisions', async () => {
    const endpoint = `${baseUrl}/admin/users/${user.id}/account-ban`;
    const submit = (banned: unknown, requestHeaders = headers()) =>
      fetch(endpoint, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify({ banned, decision: 'Причина' }),
      });

    expect((await submit(true)).status).toBe(403);
    findUserBySessionHash.mockResolvedValue({ ...user, role: 'admin' });
    const withoutCsrf = headers();
    delete (withoutCsrf as Partial<typeof withoutCsrf>)['X-YaneMedia-CSRF'];
    expect((await submit(true, withoutCsrf)).status).toBe(403);
    expect((await submit('false')).status).toBe(400);
    expect(setAccountBan).not.toHaveBeenCalled();
    for (const banned of [true, false]) {
      expect((await submit(banned)).status).toBe(204);
      expect(setAccountBan).toHaveBeenLastCalledWith(user.id, user.id, {
        banned,
        decision: 'Причина',
      });
    }
    const submitDays = (days: number) =>
      fetch(endpoint, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ banned: true, decision: 'Причина', days }),
      });
    expect((await submitDays(2)).status).toBe(400);
    expect((await submitDays(14)).status).toBe(204);
    expect(setAccountBan).toHaveBeenLastCalledWith(user.id, user.id, {
      banned: true,
      decision: 'Причина',
      days: 14,
    });
  });

  it('limits request submission to the owner and identity decisions to administrators', async () => {
    const ownerPath = '/moderation/profile-change-requests';
    const adminPath = `/admin/users/${user.id}/profile-identity`;
    const submit = (path: string, payload: object, requestHeaders = headers()) =>
      fetch(baseUrl + path, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(payload),
      });
    const body = { field: 'handle', value: 'new_handle', reason: 'Причина' };
    const grant = { field: 'handle', action: 'grant', attempts: 2, decision: 'Одобрено' };
    expect((await submit(ownerPath, body, { ...headers(), Cookie: '' })).status).toBe(401);
    expect((await submit(ownerPath, { ...body, userId: user.id })).status).toBe(400);
    expect((await submit(ownerPath, { ...body, field: 'bio' })).status).toBe(400);
    expect((await submit(ownerPath, body)).status).toBe(204);
    expect(createProfileChangeRequest).toHaveBeenCalledWith(user.id, body);
    expect((await submit(adminPath, grant)).status).toBe(403);
    expect(
      (await fetch(baseUrl + '/admin/profile-change-requests', { headers: headers() })).status,
    ).toBe(403);
    findUserBySessionHash.mockResolvedValue({ ...user, role: 'admin' });
    expect((await submit(adminPath, { ...grant, attempts: 4 })).status).toBe(400);
    expect((await submit(adminPath, { ...grant, attempts: undefined })).status).toBe(400);
    expect(
      (await submit(adminPath, { field: 'handle', action: 'reject', decision: 'Отказ' })).status,
    ).toBe(400);
    expect((await submit(adminPath, grant)).status).toBe(204);
    expect(decideProfileIdentity).toHaveBeenLastCalledWith(user.id, user.id, grant);
    expect(
      (await fetch(baseUrl + '/admin/profile-change-requests', { headers: headers() })).status,
    ).toBe(200);
  });

  it('requires a session and CSRF, then returns only the public report receipt', async () => {
    const body = { target: { type: 'review', reviewId }, reason: 'spam' };
    expect(
      await fetch(`${baseUrl}/reports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-YaneMedia-CSRF': '1' },
        body: JSON.stringify(body),
      }),
    ).toMatchObject({ status: 401 });
    expect(
      await fetch(`${baseUrl}/reports`, {
        method: 'POST',
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    ).toMatchObject({ status: 403 });

    const response = await fetch(`${baseUrl}/reports`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      data: { reportId, status: 'received', createdAt: '2026-10-13T10:00:00.000Z' },
    });
    expect(createReport).toHaveBeenCalledWith(user.id, body);
  });

  it('normalizes notes and rejects incomplete, HTML-like, and unknown input', async () => {
    const valid = await fetch(`${baseUrl}/reports`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        target: { type: 'comment', commentId },
        reason: 'other',
        note: '  Первая\tстрока\r\n\r\n\r\n Вторая  ',
      }),
    });
    expect(valid.status).toBe(201);
    expect(createReport).toHaveBeenLastCalledWith(user.id, {
      target: { type: 'comment', commentId },
      reason: 'other',
      note: 'Первая строка\n\nВторая',
    });

    const cases = [
      { target: { type: 'review' }, reason: 'spam' },
      { target: { type: 'review', reviewId, commentId }, reason: 'spam' },
      { target: { type: 'comment', commentId, extra: true }, reason: 'spam' },
      { target: { type: 'comment', commentId }, reason: 'other' },
      { target: { type: 'comment', commentId }, reason: 'abuse', note: '<b>unsafe</b>' },
      { target: { type: 'comment', commentId }, reason: 'spam', extra: true },
    ];
    createReport.mockClear();
    for (const body of cases) {
      expect(
        await fetch(`${baseUrl}/reports`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify(body),
        }),
      ).toMatchObject({ status: 400 });
    }
    expect(createReport).not.toHaveBeenCalled();
  });

  it('denies moderation endpoints to regular users', async () => {
    expect(
      await fetch(`${baseUrl}/admin/reports`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` },
      }),
    ).toMatchObject({ status: 403 });
    expect(
      await fetch(`${baseUrl}/admin/reviews/${reviewId}/hide`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ decision: 'Нарушение' }),
      }),
    ).toMatchObject({ status: 403 });
    expect(listReports).not.toHaveBeenCalled();
    expect(setReviewVisibility).not.toHaveBeenCalled();
  });

  it('lets administrators list reports and perform all audited actions', async () => {
    findUserBySessionHash.mockResolvedValue({ ...user, role: 'admin' });
    const listed = await fetch(`${baseUrl}/admin/reports?status=all&limit=10`, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });
    expect(listed.status).toBe(200);
    expect(listed.headers.get('cache-control')).toBe('no-store');
    expect(listReports).toHaveBeenCalledWith({ status: 'all', limit: 10 });

    const actions: Array<[string, jest.Mock, unknown[]]> = [
      [`/admin/reviews/${reviewId}/hide`, setReviewVisibility, [user.id, reviewId, false]],
      [`/admin/reviews/${reviewId}/restore`, setReviewVisibility, [user.id, reviewId, true]],
      [`/admin/comments/${commentId}/hide`, setCommentVisibility, [user.id, commentId, false]],
      [`/admin/comments/${commentId}/restore`, setCommentVisibility, [user.id, commentId, true]],
      [`/admin/reports/${reportId}/resolve`, decideReport, [user.id, reportId, 'resolved']],
      [`/admin/reports/${reportId}/reject`, decideReport, [user.id, reportId, 'rejected']],
    ];
    for (const [path, handler, expected] of actions) {
      const response = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ decision: '  Проверено  ' }),
      });
      expect(response.status).toBe(204);
      expect(await response.text()).toBe('');
      expect(handler).toHaveBeenLastCalledWith(...expected, { decision: 'Проверено' });
    }
  });

  it('strictly validates admin filters, identifiers, and decisions', async () => {
    findUserBySessionHash.mockResolvedValue({ ...user, role: 'admin' });
    for (const [method, path, body] of [
      ['GET', '/admin/reports?unknown=1', undefined],
      ['GET', '/admin/reports?status=invalid', undefined],
      ['POST', '/admin/reviews/not-a-review/hide', { decision: 'Проверено' }],
      ['POST', `/admin/comments/${commentId}/hide`, { decision: '<b>unsafe</b>' }],
      ['POST', `/admin/reports/${reportId}/resolve`, { decision: 'ok', extra: true }],
    ] as const) {
      expect(
        await fetch(`${baseUrl}${path}`, {
          method,
          headers: method === 'POST' ? headers() : { Cookie: `${SESSION_COOKIE_NAME}=${token}` },
          body: body ? JSON.stringify(body) : undefined,
        }),
      ).toMatchObject({ status: 400 });
    }
  });

  it('accepts a profile complaint with a valid field and rejects unknown fields', async () => {
    const target = { type: 'profile', handle: 'YaNeArt', field: 'avatar' };
    expect(
      await fetch(`${baseUrl}/reports`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ reason: 'spam', target }),
      }),
    ).toMatchObject({ status: 201 });
    expect(createReport).toHaveBeenCalledWith(
      user.id,
      expect.objectContaining({
        target: { ...target, handle: 'yaneart' },
      }),
    );
    expect(
      await fetch(`${baseUrl}/reports`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ reason: 'spam', target: { ...target, field: 'email' } }),
      }),
    ).toMatchObject({ status: 400 });
  });

  it('requires admin access for workspace data and CSRF for workspace actions', async () => {
    expect(await fetch(`${baseUrl}/admin/users?q=art`)).toMatchObject({ status: 401 });
    expect(await fetch(`${baseUrl}/admin/users?q=art`, { headers: headers() })).toMatchObject({
      status: 403,
    });
    expect(await fetch(`${baseUrl}/moderation/inbox`, { headers: headers() })).toMatchObject({
      status: 200,
    });
    expect(getInbox).toHaveBeenCalledWith(user.id);
    findUserBySessionHash.mockResolvedValue({ ...user, role: 'admin' });
    expect(await fetch(`${baseUrl}/admin/users?q=art`, { headers: headers() })).toMatchObject({
      status: 200,
    });
    expect(searchUsers).toHaveBeenCalledWith('art');
    const endpoint = `${baseUrl}/admin/users/${user.id}/posting-restriction`;
    const body = JSON.stringify({ days: 7, decision: 'Причина' });
    const withoutCsrf = headers();
    const { 'X-YaneMedia-CSRF': _removed, ...sessionOnly } = withoutCsrf;
    expect(await fetch(endpoint, { method: 'POST', headers: sessionOnly, body })).toMatchObject({
      status: 403,
    });
    expect(await fetch(endpoint, { method: 'POST', headers: headers(), body })).toMatchObject({
      status: 204,
    });
    expect(setPostingRestriction).toHaveBeenCalledWith(user.id, user.id, {
      days: 7,
      decision: 'Причина',
    });
    expect(
      await fetch(`${baseUrl}/admin/reports/${reportId}/hide-and-resolve`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ decision: 'Причина' }),
      }),
    ).toMatchObject({ status: 204 });
    expect(hideAndResolve).toHaveBeenCalledWith(user.id, reportId, { decision: 'Причина' });
  });
});
