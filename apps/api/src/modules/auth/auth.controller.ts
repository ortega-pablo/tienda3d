import {
  Body,
  Controller,
  Get,
  HttpCode,
  Patch,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import {
  changeOwnPasswordSchema,
  loginSchema,
  type ChangeOwnPasswordInput,
  type LoginInput,
} from '@tienda3d/shared';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Public } from '@/common/decorators/public.decorator';
import { AllowWithTemporaryPassword } from '@/common/decorators/temporary-password.decorator';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { AuthService, type AuthenticatedUser, type AccessPayload } from './auth.service';
import { REFRESH_COOKIE, clearAuthCookies, setAuthCookies } from './auth.cookies';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
  ) {}

  private get isProd(): boolean {
    return this.config.get<string>('NODE_ENV') === 'production';
  }

  /**
   * Valida con el mismo esquema que el formulario del panel, con los mensajes
   * en castellano (F27·10). El límite de 10 por minuto es por IP de quien entra.
   */
  @Public()
  @Throttle({ auth: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(ZodValidation(loginSchema)) body: LoginInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: AuthenticatedUser }> {
    const result = await this.auth.login(body.email, body.password);
    setAuthCookies(res, result, this.isProd);
    return { user: result.user };
  }

  @Public()
  @Throttle({ auth: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ ok: true }> {
    const cookies = (req as Request & { cookies?: Record<string, string> }).cookies;
    const refresh = cookies?.[REFRESH_COOKIE];
    if (!refresh) throw new UnauthorizedException('Sin refresh token');
    const tokens = await this.auth.refresh(refresh);
    setAuthCookies(res, tokens, this.isProd);
    return { ok: true };
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const cookies = (req as Request & { cookies?: Record<string, string> }).cookies;
    await this.auth.logout(cookies?.[REFRESH_COOKIE]);
    clearAuthCookies(res);
  }

  @UseGuards(JwtAuthGuard)
  @AllowWithTemporaryPassword()
  @Get('me')
  async me(@CurrentUser() user: AccessPayload): Promise<AuthenticatedUser> {
    return this.auth.getCurrentUser(user.sub);
  }

  /**
   * Cada usuario cambia la suya desde su perfil, con la actual (F26·1, D31).
   * Solo pide sesión, no un permiso, y es lo único que se puede hacer con una
   * contraseña temporal. Cierra las otras sesiones; esta sigue con las cookies
   * nuevas. Pide la actual, así que tiene el mismo límite que el login.
   */
  @Throttle({ auth: { limit: 10, ttl: 60_000 } })
  @AllowWithTemporaryPassword()
  @Patch('me/password')
  @HttpCode(200)
  async changeOwnPassword(
    @CurrentUser() user: AccessPayload,
    @Body(ZodValidation(changeOwnPasswordSchema)) body: ChangeOwnPasswordInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: AuthenticatedUser }> {
    const result = await this.auth.changeOwnPassword(
      user.sub,
      body.currentPassword,
      body.newPassword,
    );
    setAuthCookies(res, result, this.isProd);
    return { user: result.user };
  }
}
