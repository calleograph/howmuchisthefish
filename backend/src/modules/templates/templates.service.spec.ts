jest.mock('@nestjs/config', () => ({
  ConfigService: class ConfigService {},
  ConfigModule: {},
}));
jest.mock('../auth/auth.service', () => ({
  AuthService: class AuthService {},
}));
// mjml-render тянет ESM-зависимость parse5 8.x (обновлена из-за advisory);
// в этом unit-тесте рендер замокан и передаётся в конструктор.
jest.mock('./mjml-render.service', () => ({
  MjmlRenderService: class MjmlRenderService {},
}));

import { TemplatesService } from './templates.service';

describe('TemplatesService — preview override и isArchived', () => {
  let prisma: any;
  let mjml: any;
  let service: TemplatesService;
  let template: any;

  beforeEach(() => {
    template = {
      id: 'tpl-1',
      name: 'Шаблон',
      subject: 'Тема',
      mjmlSource: '<mjml><mj-body>сохранённый</mj-body></mjml>',
      htmlCache: '<html>cached</html>',
      variables: [],
      isArchived: false,
      attachments: [],
    };
    prisma = {
      mailTemplate: {
        findUnique: jest.fn(async ({ where }: any) =>
          where.id === template.id ? { ...template } : null,
        ),
        update: jest.fn(async ({ where, data }: any) => ({
          ...template,
          ...data,
          id: where.id,
        })),
      },
    };
    mjml = {
      renderWithData: jest.fn(async (src: string, data: any) => ({
        html: `${src}|${JSON.stringify(data)}`,
        errors: [],
      })),
      compileOrThrow: jest.fn(async () => '<html>compiled</html>'),
      extractVariables: jest.fn(() => ['firstName']),
    };
    service = new TemplatesService(
      prisma,
      mjml,
      { get: jest.fn(() => '/tmp') } as any,
      { audit: jest.fn() } as any,
    );
  });

  it('preview с mjmlSource рендерит несохранённый исходник и не меняет шаблон', async () => {
    const override = '<mjml><mj-body>черновик</mj-body></mjml>';
    const res = await service.preview('tpl-1', { firstName: 'Иван' }, override);
    expect(prisma.mailTemplate.findUnique).toHaveBeenCalled();
    expect(mjml.renderWithData).toHaveBeenCalledWith(override, {
      firstName: 'Иван',
    });
    expect(res.html).toContain('черновик');
    expect(prisma.mailTemplate.update).not.toHaveBeenCalled();
  });

  it('preview без override рендерит сохранённый исходник, с пустой строкой — именно её', async () => {
    await service.preview('tpl-1', { firstName: 'Иван' });
    expect(mjml.renderWithData).toHaveBeenLastCalledWith(template.mjmlSource, {
      firstName: 'Иван',
    });
    await service.preview('tpl-1', {}, '');
    expect(mjml.renderWithData).toHaveBeenLastCalledWith('', {});
  });

  it('update прокидывает isArchived=true/false, не трогая остальные поля', async () => {
    await service.update('tpl-1', { isArchived: true });
    expect(prisma.mailTemplate.update).toHaveBeenLastCalledWith({
      where: { id: 'tpl-1' },
      data: expect.objectContaining({
        name: undefined,
        subject: undefined,
        mjmlSource: undefined,
        htmlCache: template.htmlCache,
        isArchived: true,
      }),
    });
    await service.update('tpl-1', { isArchived: false });
    expect(prisma.mailTemplate.update).toHaveBeenLastCalledWith({
      where: { id: 'tpl-1' },
      data: expect.objectContaining({ isArchived: false }),
    });
    await service.update('tpl-1', { name: 'Новое имя' });
    const data = prisma.mailTemplate.update.mock.calls.at(-1)[0].data;
    expect(data.name).toBe('Новое имя');
    expect(data.isArchived).toBeUndefined();
  });
});
