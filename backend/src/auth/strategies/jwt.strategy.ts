import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../prisma/prisma.service';
import { mensajeCierre, motivoVencimiento } from '../sesiones.util';

export interface JwtPayload {
  sub: string;
  /** Id de la Sesion (dispositivo). Falta en tokens emitidos antes de las sesiones. */
  sid?: string;
  email: string;
  role: string;
  nombre: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private readonly prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: process.env.JWT_SECRET || 'dev-secret-inseguro-cambiame',
    });
  }

  /**
   * Se confirma en CADA peticion que el usuario del token sigue existiendo y
   * activo. Antes solo se confiaba en el contenido del token, asi que:
   *  - un usuario dado de baja seguia pudiendo usar su sesion hasta que
   *    caducara (8h);
   *  - si la base se restauro a un punto anterior a ese usuario, el token
   *    apuntaba a un id inexistente y cada venta reventaba con un choque de
   *    llave foranea ("hace referencia a un registro que ya no existe").
   * Con la validacion, en ese caso el frontend recibe un 401 limpio y manda a
   * iniciar sesion de nuevo.
   */
  async validate(payload: JwtPayload) {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, role: true, nombre: true, activo: true },
    });
    if (!user || !user.activo) {
      throw new UnauthorizedException('La sesion ya no es valida. Vuelve a iniciar sesion.');
    }

    // El token solo vale mientras su sesion siga abierta: asi se puede cerrar
    // desde el servidor (otro dispositivo entro con la misma cuenta, un admin
    // la cerro, o vencio por inactividad / app cerrada). Los tokens de antes
    // de las sesiones no traen sid y piden entrar de nuevo una sola vez.
    const sesion = payload.sid
      ? await this.prisma.sesion.findUnique({ where: { id: payload.sid } })
      : null;
    if (!sesion || sesion.userId !== user.id) throw sesionInvalida(null);
    if (sesion.cerradaEn) throw sesionInvalida(sesion.motivoCierre);
    const vencida = motivoVencimiento(sesion);
    if (vencida) {
      await this.prisma.sesion.updateMany({
        where: { id: sesion.id, cerradaEn: null },
        data: { cerradaEn: new Date(), motivoCierre: vencida },
      });
      throw sesionInvalida(vencida);
    }

    return { userId: user.id, email: user.email, role: user.role, nombre: user.nombre, sesionId: sesion.id };
  }
}

function sesionInvalida(motivo: string | null) {
  return new UnauthorizedException({
    message: mensajeCierre(motivo),
    detalle: { codigo: 'SESION_CERRADA', motivo },
  });
}
