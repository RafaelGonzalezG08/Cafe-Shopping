import { ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { SetupDto } from './dto/setup.dto';
import { AuditService } from '../audit/audit.service';
import { EMAIL_USUARIO_VENTAS_WEB } from '../prisma/bootstrap.service';
import { Role } from '../common/enums';
import {
  describirDispositivo,
  MotivoCierre,
  motivoVencimiento,
  SEGUNDOS_LATIDO,
} from './sesiones.util';

/** Datos del dispositivo que inicia sesion (los toma el controlador de la peticion). */
export interface ClienteSesion {
  userAgent?: string;
  ip?: string;
}

const SALT_ROUNDS = 10;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly audit: AuditService,
  ) {}

  /**
   * true solo en una instalacion que todavia no tiene ningun usuario real
   * (sin contar al usuario de sistema de ventas web). Decide si el frontend
   * muestra la pantalla de "crear administrador" en vez del login.
   *
   * Al ACTUALIZAR la app la base de datos se conserva (vive en la carpeta de
   * datos del usuario, no en la del programa), asi que ya hay usuarios y esto
   * da false: la actualizacion nunca vuelve a pedir crear el administrador.
   */
  async necesitaConfiguracionInicial(): Promise<boolean> {
    const usuarios = await this.prisma.user.count({
      where: { email: { not: EMAIL_USUARIO_VENTAS_WEB } },
    });
    return usuarios === 0;
  }

  /**
   * Crea el administrador del primer arranque y deja la sesion iniciada.
   * Solo funciona mientras NO exista ningun usuario real: despues responde
   * 409, asi que no sirve para crear administradores a escondidas.
   */
  async configuracionInicial(dto: SetupDto, cliente: ClienteSesion) {
    const email = dto.email.trim();
    const user = await this.prisma.$transaction(async (tx) => {
      const usuarios = await tx.user.count({
        where: { email: { not: EMAIL_USUARIO_VENTAS_WEB } },
      });
      if (usuarios > 0) {
        throw new ConflictException('La aplicacion ya esta configurada. Inicia sesion.');
      }
      return tx.user.create({
        data: {
          nombre: dto.nombre.trim(),
          email,
          passwordHash: await bcrypt.hash(dto.password, SALT_ROUNDS),
          role: Role.ADMIN,
          activo: true,
        },
      });
    });

    await this.audit.log('User', user.id, 'CREATE', user.id, {
      nombre: user.nombre,
      email: user.email,
      role: user.role,
      origen: 'configuracion-inicial',
    });

    return this.abrirSesion(user, cliente);
  }

  /**
   * Inicia sesion. Una cuenta solo puede estar abierta en UN dispositivo a la
   * vez: si ya hay una sesion viva en otro, responde 409 SESION_ACTIVA con el
   * dispositivo y su ultima actividad, y el frontend ofrece "cerrar la otra
   * sesion y entrar aqui" (reintento con forzar = true).
   */
  async login(dto: LoginDto, cliente: ClienteSesion) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (!user || !user.activo) {
      throw new UnauthorizedException('Credenciales invalidas.');
    }

    const passwordOk = await bcrypt.compare(dto.password, user.passwordHash);
    if (!passwordOk) {
      throw new UnauthorizedException('Credenciales invalidas.');
    }

    const otra = await this.sesionViva(user.id);
    if (otra) {
      if (!dto.forzar) {
        throw new ConflictException({
          message: `Tu cuenta ya esta abierta en otro dispositivo (${otra.dispositivo}).`,
          detalle: {
            codigo: 'SESION_ACTIVA',
            dispositivo: otra.dispositivo,
            ultimaInteraccion: otra.ultimaInteraccion,
          },
        });
      }
      await this.cerrar(otra.id, MotivoCierre.OTRO_DISPOSITIVO);
    }

    return this.abrirSesion(user, cliente);
  }

  /** Latido del dispositivo: sigue vivo, y cuando fue la ultima vez que el usuario toco la app. */
  async latido(sesionId: string, interaccion?: string) {
    const ahora = new Date();
    const sesion = await this.prisma.sesion.findUnique({ where: { id: sesionId } });
    if (!sesion) return { ok: false };
    // La hora de interaccion la manda el dispositivo: se acota a [la que ya
    // habia, ahora] para que un reloj adelantado no extienda la sesion.
    const pedida = interaccion ? new Date(interaccion) : null;
    const nueva =
      pedida && !isNaN(pedida.getTime()) && pedida > sesion.ultimaInteraccion
        ? new Date(Math.min(pedida.getTime(), ahora.getTime()))
        : sesion.ultimaInteraccion;
    await this.prisma.sesion.update({
      where: { id: sesionId },
      data: { ultimoLatido: ahora, ultimaInteraccion: nueva },
    });
    return { ok: true };
  }

  async cerrarSesionPropia(sesionId: string) {
    await this.cerrar(sesionId, MotivoCierre.CERRADA_POR_USUARIO);
  }

  /** Sesiones vivas de todos los usuarios, para la pantalla de Usuarios. */
  async sesionesActivas(sesionActualId: string) {
    await this.cerrarVencidas();
    const sesiones = await this.prisma.sesion.findMany({
      where: { cerradaEn: null },
      orderBy: { ultimaInteraccion: 'desc' },
      include: { user: { select: { nombre: true, email: true, role: true } } },
    });
    return sesiones.map((s) => ({
      id: s.id,
      dispositivo: s.dispositivo,
      creadaEn: s.creadaEn,
      ultimaInteraccion: s.ultimaInteraccion,
      usuario: s.user,
      esActual: s.id === sesionActualId,
    }));
  }

  async cerrarPorAdmin(sesionId: string, adminId: string) {
    const sesion = await this.prisma.sesion.findUnique({ where: { id: sesionId } });
    if (!sesion || sesion.cerradaEn) throw new NotFoundException('Esa sesion ya no esta abierta.');
    await this.cerrar(sesionId, MotivoCierre.ADMIN);
    await this.audit.log('Sesion', sesionId, 'UPDATE', adminId, { accion: 'cerrar-sesion', usuario: sesion.userId });
    return { ok: true };
  }

  /**
   * Sesion viva de un usuario (o null). De paso cierra las vencidas: un
   * celular que se apago sin cerrar sesion no debe bloquear la entrada.
   */
  private async sesionViva(userId: string) {
    const abiertas = await this.prisma.sesion.findMany({ where: { userId, cerradaEn: null } });
    let viva: (typeof abiertas)[number] | null = null;
    for (const s of abiertas) {
      const motivo = motivoVencimiento(s);
      if (motivo) await this.cerrar(s.id, motivo);
      else if (!viva || s.ultimaInteraccion > viva.ultimaInteraccion) viva = s;
    }
    return viva;
  }

  private async cerrarVencidas() {
    const abiertas = await this.prisma.sesion.findMany({ where: { cerradaEn: null } });
    for (const s of abiertas) {
      const motivo = motivoVencimiento(s);
      if (motivo) await this.cerrar(s.id, motivo);
    }
  }

  private async cerrar(sesionId: string, motivo: MotivoCierre) {
    await this.prisma.sesion.updateMany({
      where: { id: sesionId, cerradaEn: null },
      data: { cerradaEn: new Date(), motivoCierre: motivo },
    });
  }

  private async abrirSesion(
    user: { id: string; email: string; role: string; nombre: string },
    cliente: ClienteSesion,
  ) {
    const sesion = await this.prisma.sesion.create({
      data: { userId: user.id, dispositivo: describirDispositivo(cliente.userAgent), ip: cliente.ip },
    });
    const payload = { sub: user.id, sid: sesion.id, email: user.email, role: user.role, nombre: user.nombre };
    return {
      accessToken: this.jwtService.sign(payload),
      user: { id: user.id, email: user.email, role: user.role, nombre: user.nombre },
      latidoSegundos: SEGUNDOS_LATIDO,
    };
  }

  /**
   * Crea un nuevo usuario. Pensado para uso administrativo (ver UsersModule),
   * pero tambien sirve para el registro inicial (ej. seed / primer admin).
   */
  async register(dto: RegisterDto, creatorUserId?: string) {
    const existing = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (existing) {
      throw new ConflictException('Ya existe un usuario con ese correo.');
    }

    const passwordHash = await bcrypt.hash(dto.password, SALT_ROUNDS);
    const user = await this.prisma.user.create({
      data: {
        nombre: dto.nombre,
        email: dto.email,
        passwordHash,
        role: dto.role ?? 'CAJERO',
      },
    });

    await this.audit.log('User', user.id, 'CREATE', creatorUserId, {
      nombre: user.nombre,
      email: user.email,
      role: user.role,
    });

    // Solo los datos: crear un usuario NO inicia sesion con el (abriria una
    // sesion fantasma a su nombre y le bloquearia la entrada).
    return { user: { id: user.id, email: user.email, role: user.role, nombre: user.nombre } };
  }
}
