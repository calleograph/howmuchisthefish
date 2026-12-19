import { fetchODataUsers } from './odata.adapter';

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
    );
    expect(result.pages).toBe(50);
    expect(result.users).toHaveLength(50);
    expect(result.errors[0]).toContain('50');
  });
});
