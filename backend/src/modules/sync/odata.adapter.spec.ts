import { fetchODataUsers } from './odata.adapter';

const publicLookup = jest.fn(async () => [
  { address: '93.184.216.34', family: 4 },
]);
const opts = { lookup: publicLookup };

const jsonResponse = (body: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }) as unknown as Response;

describe('fetchODataUsers', () => {
  it('ходит по @odata.nextLink, маппит вложенные поля и скипает записи без email', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          value: [
            {
              user: { mail: 'Ivan@Example.com', firstName: 'Ivan' },
              lastName: 'Petrov',
              dept: 'IT',
              position: 'Engineer',
              group: 'Staff',
            },
            { lastName: 'NoEmail' },
          ],
          '@odata.nextLink': '/odata/users?$skiptoken=2',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          value: [{ user: { mail: 'anna@example.com' }, lastName: 'Sidorova' }],
        }),
      ) as unknown as typeof fetch;

    const result = await fetchODataUsers(
      {
        url: 'https://odata.example.com/odata/users',
        emailField: 'user.mail',
        firstNameField: 'user.firstName',
        departmentField: 'dept',
        groupField: 'group',
      },
      'secret-token',
      fetchImpl,
      opts,
    );

    expect(result.pages).toBe(2);
    expect(result.skipped).toBe(1);
    expect(result.errors).toEqual([]);
    expect(result.users).toEqual([
      {
        email: 'ivan@example.com',
        firstName: 'Ivan',
        lastName: 'Petrov',
        department: 'IT',
        position: 'Engineer',
        groupName: 'Staff',
      },
      { email: 'anna@example.com', firstName: '', lastName: 'Sidorova' },
    ]);

    const firstCall = (fetchImpl as jest.Mock).mock.calls[0];
    expect(firstCall[0]).toBe('https://odata.example.com/odata/users');
    expect(firstCall[1].headers).toEqual({
      Accept: 'application/json',
      Authorization: 'Bearer secret-token',
    });
    const secondCall = (fetchImpl as jest.Mock).mock.calls[1];
    expect(secondCall[0]).toBe(
      'https://odata.example.com/odata/users?$skiptoken=2',
    );
  });

  it('поддерживает fieldMap и odata.nextLink без Authorization без секрета', async () => {
    const fetchImpl = jest.fn().mockResolvedValueOnce(
      jsonResponse({
        value: [{ mail: 'A@B.COM', name: 'A', surname: 'B' }],
        'odata.nextLink': null,
      }),
    ) as unknown as typeof fetch;

    const result = await fetchODataUsers(
      {
        url: 'https://example.com/api/users',
        fieldMap: { email: 'mail', firstName: 'name', lastName: 'surname' },
      },
      undefined,
      fetchImpl,
      opts,
    );

    expect(result.users).toEqual([
      { email: 'a@b.com', firstName: 'A', lastName: 'B' },
    ]);
    const headers = (fetchImpl as jest.Mock).mock.calls[0][1].headers;
    expect(headers).toEqual({ Accept: 'application/json' });
  });

  it('HTTP-ошибку первой страницы возвращает в errors, не бросая', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 503)) as unknown as typeof fetch;

    const result = await fetchODataUsers(
      { url: 'https://example.com/users' },
      undefined,
      fetchImpl,
      opts,
    );
    expect(result.users).toEqual([]);
    expect(result.pages).toBe(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('HTTP 503');
  });

  it('сетевую ошибку первой страницы пробрасывает наружу', async () => {
    const fetchImpl = jest
      .fn()
      .mockRejectedValueOnce(
        new Error('ECONNREFUSED'),
      ) as unknown as typeof fetch;

    await expect(
      fetchODataUsers(
        { url: 'https://example.com/users' },
        undefined,
        fetchImpl,
        opts,
      ),
    ).rejects.toThrow(/ECONNREFUSED/);
  });

  it('сетевую ошибку следующей страницы складывает в errors, сохраняя уже полученных', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          value: [{ email: 'a@b.com', firstName: 'A', lastName: 'B' }],
          '@odata.nextLink': 'https://example.com/users?page=2',
        }),
      )
      .mockRejectedValueOnce(new Error('timeout')) as unknown as typeof fetch;

    const result = await fetchODataUsers(
      { url: 'https://example.com/users' },
      undefined,
      fetchImpl,
      opts,
    );
    expect(result.users).toHaveLength(1);
    expect(result.pages).toBe(1);
    expect(result.errors[0]).toContain('timeout');
  });

  it('останавливается на 50 страницах и сообщает о неполноте', async () => {
    let page = 0;
    const fetchImpl = jest.fn(async () => {
      page++;
      return jsonResponse({
        value: [
          { email: `u${page}@example.com`, firstName: 'U', lastName: 'X' },
        ],
        '@odata.nextLink': `/users?page=${page + 1}`,
      });
    }) as unknown as typeof fetch;

    const result = await fetchODataUsers(
      { url: 'https://example.com/users' },
      undefined,
      fetchImpl,
      opts,
    );
    expect(result.pages).toBe(50);
    expect(result.users).toHaveLength(50);
    expect(result.errors[0]).toContain('50');
  });

  it('отклоняет приватный/loopback URL и хост с приватным DNS', async () => {
    const fetchImpl = jest.fn() as unknown as typeof fetch;
    await expect(
      fetchODataUsers({ url: 'http://127.0.0.1/odata' }, undefined, fetchImpl, {
        lookup: publicLookup,
      }),
    ).rejects.toThrow(/не является публичным/);
    await expect(
      fetchODataUsers(
        { url: 'https://odata.internal.example/odata' },
        undefined,
        fetchImpl,
        { lookup: jest.fn(async () => [{ address: '10.1.2.3', family: 4 }]) },
      ),
    ).rejects.toThrow(/непубличный адрес/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('пропускает внутренний OData только по точному allowlist-хосту', async () => {
    const fetchImpl = jest.fn().mockResolvedValueOnce(
      jsonResponse({
        value: [{ email: 'a@b.com', firstName: 'A', lastName: 'B' }],
      }),
    ) as unknown as typeof fetch;
    const result = await fetchODataUsers(
      { url: 'http://odata.corp.local/users' },
      undefined,
      fetchImpl,
      { lookup: jest.fn(), allowedHosts: ['odata.corp.local'] },
    );
    expect(result.users).toHaveLength(1);
    expect(result.errors).toEqual([]);
    const firstCall = (fetchImpl as jest.Mock).mock.calls[0];
    expect(firstCall[1].redirect).toBe('manual');
  });

  it('блокирует @odata.nextLink на другой origin', async () => {
    const fetchImpl = jest.fn().mockResolvedValueOnce(
      jsonResponse({
        value: [{ email: 'a@b.com', firstName: 'A', lastName: 'B' }],
        '@odata.nextLink': 'https://evil.example/users?page=2',
      }),
    ) as unknown as typeof fetch;
    const result = await fetchODataUsers(
      { url: 'https://example.com/users' },
      undefined,
      fetchImpl,
      opts,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.users).toHaveLength(1);
    expect(result.errors[0]).toContain('неразрешённый origin');
  });

  it('блокирует редирект OData (redirect: manual)', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse({}, 302)) as unknown as typeof fetch;
    const result = await fetchODataUsers(
      { url: 'https://example.com/users' },
      undefined,
      fetchImpl,
      opts,
    );
    expect(result.users).toEqual([]);
    expect(result.errors[0]).toContain('редиректы');
  });
});
