import { PrismaService } from "src/prismaClient/prisma.service";
import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import { verifyJWT } from "src/utils/verifyJWT.util";

type CachedUser = {
  id: string;
  email: string;
  role: string;
  name: string | null;
};

@Injectable()
export class JwtAuthGuard extends AuthGuard("jwt") implements CanActivate {
  private readonly userCache = new Map<
    string,
    { user: CachedUser; expiresAt: number }
  >();
  private static readonly CACHE_TTL_MS = 10_000;
  private static readonly CACHE_MAX = 1000;

  constructor(private readonly prisma: PrismaService) {
    super();
  }
  private async loadUser(payload: any): Promise<CachedUser | null> {
    const userId = String(payload.sub);
    const cached = this.userCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) return cached.user;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, role: true, name: true },
    });
    if (!user) {
      this.userCache.delete(userId);
      return null;
    }
    if (this.userCache.size >= JwtAuthGuard.CACHE_MAX) {
      const oldest = this.userCache.keys().next().value;
      if (oldest !== undefined) this.userCache.delete(oldest);
    }
    this.userCache.set(userId, {
      user,
      expiresAt: Date.now() + JwtAuthGuard.CACHE_TTL_MS,
    });
    return user;
  }
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const auth = req.headers.authorization;
    if (!auth) return false;
    const token = auth.split(" ")[1];
    if (!token) return false;
    try {
      const payload = await verifyJWT(token);
      if (!payload?.sub) return false;

      const user = await this.loadUser(payload);
      if (!user) return false;
      req.user = {
        id: user.id,
        userId: user.id,
        email: user.email,
        role: user.role,
        name: user.name,
      };

      return true;
    } catch {
      return false;
    }
  }
}
