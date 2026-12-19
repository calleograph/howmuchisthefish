import {
  fetchLdapUsers,
  mapLdapEntries,
  validateLdapConfig,
} from './ldap.adapter';

describe('LDAP adapter', () => {
  const originalEnv = process.env.ALLOW_INSECURE_LDAP;
  afterEach(() => {
    if (originalEnv === undefined) delete process.env.ALLOW_INSECURE_LDAP;
    else process.env.ALLOW_INSECURE_LDAP = originalEnv;
  });

  describe('mapLdapEntries', () => {
    it('извлекает строки, массивы и Buffer, регистронезависимо, email в нижнем регистре', () => {
      const result = mapLdapEntries(
        [
          {
            dn: 'cn=Ivan,dc=example,dc=com',
            MAIL: 'Ivan@Example.COM',
            givenName: 'Ivan',
            sn: ['Petrov', 'Second'],
            department: ['IT'],
            title: Buffer.from('Engineer'),
            memberOf: ['Staff', 'Other'],
          },
          { dn: 'cn=Ghost,dc=example,dc=com', sn: 'NoMail' },
        ],
        { group: 'memberOf' },
      );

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
      ]);
    });

    it('использует маппинг атрибутов по умолчанию', () => {
      const result = mapLdapEntries([
        {
          mail: 'a@b.com',
          givenName: 'A',
          sn: 'B',
          department: 'Sales',
          title: 'Lead',
        },
      ]);
      expect(result.users).toEqual([
        {
          email: 'a@b.com',
          firstName: 'A',
          lastName: 'B',
          department: 'Sales',
          position: 'Lead',
        },
      ]);
    });
  });

  describe('validateLdapConfig', () => {
    it('отклоняет не-ldap URL и отсутствие baseDn', () => {
      expect(() =>
        validateLdapConfig({ url: 'http://x', baseDn: 'dc=x' }),
      ).toThrow(/ldap/);
      expect(() => validateLdapConfig({ url: 'ldaps://x' })).toThrow(/baseDn/);
    });

    it('запрещает ldap:// без ALLOW_INSECURE_LDAP=true', () => {
      delete process.env.ALLOW_INSECURE_LDAP;
      expect(() =>
        validateLdapConfig({ url: 'ldap://x', baseDn: 'dc=x' }),
      ).toThrow(/ALLOW_INSECURE_LDAP/);
      process.env.ALLOW_INSECURE_LDAP = 'true';
      expect(() =>
        validateLdapConfig({ url: 'ldap://x', baseDn: 'dc=x' }),
      ).not.toThrow();
      expect(() =>
        validateLdapConfig({ url: 'ldaps://x', baseDn: 'dc=x' }),
      ).not.toThrow();
    });
  });

  describe('fetchLdapUsers', () => {
    it('биндится, ищет с пагинацией и всегда делает unbind', async () => {
      const client = {
        bind: jest.fn().mockResolvedValue(undefined),
        search: jest.fn().mockResolvedValue({
          searchEntries: [
            { mail: 'A@B.com', givenName: 'A', sn: 'B', uid: 'staff' },
          ],
        }),
        unbind: jest.fn().mockResolvedValue(undefined),
      };
      const factory = jest.fn().mockReturnValue(client);

      const result = await fetchLdapUsers(
        {
          url: 'ldaps://ldap.example.com:636',
          bindDn: 'cn=svc,dc=example,dc=com',
          baseDn: 'dc=example,dc=com',
          userFilter: '(uid=*)',
          attributes: { group: 'uid' },
        },
        'p@ss',
        factory,
      );

      expect(factory).toHaveBeenCalledWith({
        url: 'ldaps://ldap.example.com:636',
        timeout: 15000,
        connectTimeout: 10000,
      });
      expect(client.bind).toHaveBeenCalledWith(
        'cn=svc,dc=example,dc=com',
        'p@ss',
      );
      expect(client.search).toHaveBeenCalledWith('dc=example,dc=com', {
        scope: 'sub',
        filter: '(uid=*)',
        attributes: ['mail', 'givenName', 'sn', 'department', 'title', 'uid'],
        paged: { pageSize: 500 },
        sizeLimit: 50000,
      });
      expect(result.pages).toBe(1);
      expect(result.users).toEqual([
        { email: 'a@b.com', firstName: 'A', lastName: 'B', groupName: 'staff' },
      ]);
      expect(client.unbind).toHaveBeenCalledTimes(1);
    });

    it('не биндится без bindDn и делает unbind даже при ошибке поиска', async () => {
      const client = {
        bind: jest.fn(),
        search: jest.fn().mockRejectedValue(new Error('LDAP down')),
        unbind: jest.fn().mockResolvedValue(undefined),
      };
      await expect(
        fetchLdapUsers(
          { url: 'ldaps://x', baseDn: 'dc=x' },
          undefined,
          () => client,
        ),
      ).rejects.toThrow('LDAP down');
      expect(client.bind).not.toHaveBeenCalled();
      expect(client.unbind).toHaveBeenCalledTimes(1);
    });
  });
});
