import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { PrismaService } from '../../prisma/prisma.service';
import type { Principal } from '../auth/permissions';

const MUTATIONS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SKIP_PREFIXES = [
  '/t/',
  '/lp/',
  '/q/',
  '/api/auth/',
  '/api/internal/',
  '/api/tls-ask',
];

/**
 * Пишет в audit_logs каждую успешную мутацию API (ADR-0003). Тела запросов
 * не сохраняются — только метод, путь, статус, субъект и IP.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AuditInterceptor.name);

  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest();
    const method: string = req.method;
    const path: string = (req.originalUrl ?? req.url ?? '').split('?')[0];
    if (
      !MUTATIONS.has(method) ||
      SKIP_PREFIXES.some((p) => path.startsWith(p))
    ) {
      return next.handle();
    }
    const user = req.user as Principal | undefined;
    const entityType = path.replace(/^\/api\//, '').split('/')[0] || 'unknown';
    const entityId: string | null =
      req.params?.id ?? req.params?.userId ?? null;

    return next.handle().pipe(
      tap({
        next: () => {
          const status =
            context.switchToHttp().getResponse()?.statusCode ?? 200;
          void this.write({
            userId: user && user.authType === 'session' ? user.id : null,
            action: `http:${method} ${path}`,
            entityType,
            entityId,
            metadata: { status, actor: user?.email ?? null },
            ipAddress: req.ip ?? null,
          });
        },
      }),
    );
  }

  private async write(data: {
    userId: string | null;
    action: string;
    entityType: string;
    entityId: string | null;
    metadata: Record<string, unknown>;
    ipAddress: string | null;
  }) {
    try {
      await this.prisma.auditLog.create({ data: data as never });
    } catch (err) {
      this.logger.warn(`audit write failed: ${(err as Error).message}`);
    }
  }
}
