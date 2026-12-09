import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { AuthService } from './auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

const CLIENTE = { userAgent: 'Mozilla/5.0 (Linux; Android 14; wv) Chrome/120', ip: '192.168.1.20' };

describe('AuthService', () => {
  let service: AuthService;
  let prisma: {
    user: { findUnique: jest.Mock };
    sesion: { findMany: jest.Mock; create: jest.Mock; updateMany: jest.Mock };
  };

  beforeEach(async () => {
    prisma = {
      user: { findUnique: jest.fn() },
      sesion: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({ id: 'ses-nueva' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: JwtService,
          useValue: { sign: jest.fn().mockReturnValue('fake-jwt-token') },
        },
        { provide: AuditService, useValue: { log: jest.fn() } },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('deberia rechazar credenciales de un usuario inexistente', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(
      service.login({ email: 'nadie@cafeshopping.com', password: '123456' }, CLIENTE),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('deberia rechazar una contraseña incorrecta', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: '1',
      email: 'admin@cafeshopping.com',
      passwordHash: await bcrypt.hash('correcta', 10),
      role: 'ADMIN',
      nombre: 'Admin',
      activo: true,
    });

    await expect(
      service.login({ email: 'admin@cafeshopping.com', password: 'incorrecta' }, CLIENTE),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('deberia devolver un token cuando las credenciales son correctas', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: '1',
      email: 'admin@cafeshopping.com',
      passwordHash: await bcrypt.hash('correcta', 10),
      role: 'ADMIN',
      nombre: 'Admin',
      activo: true,
    });

    const result = await service.login({
      email: 'admin@cafeshopping.com',
      password: 'correcta',
    }, CLIENTE);

    expect(result.accessToken).toBe('fake-jwt-token');
    expect(result.user.email).toBe('admin@cafeshopping.com');
  });
describe('una sola sesion por cuenta', () => {
    const minutos = (n: number) => new Date(Date.now() - n * 60_000);
    beforeEach(async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: '1',
        email: 'admin@cafeshopping.com',
        passwordHash: await bcrypt.hash('correcta', 10),
        role: 'ADMIN',
        nombre: 'Admin',
        activo: true,
      });
    });
    const entrar = (forzar?: boolean) =>
      service.login({ email: 'admin@cafeshopping.com', password: 'correcta', forzar }, CLIENTE);

    it('rechaza con SESION_ACTIVA si la cuenta esta abierta en otro dispositivo', async () => {
      prisma.sesion.findMany.mockResolvedValue([
        { id: 'otra', userId: '1', dispositivo: 'Computadora (app de escritorio)', cerradaEn: null, ultimoLatido: minutos(1), ultimaInteraccion: minutos(2) },
      ]);
      await expect(entrar()).rejects.toMatchObject({
        response: { detalle: { codigo: 'SESION_ACTIVA', dispositivo: 'Computadora (app de escritorio)' } },
      });
      expect(prisma.sesion.create).not.toHaveBeenCalled();
    });

    it('con forzar cierra la otra sesion y entra', async () => {
      prisma.sesion.findMany.mockResolvedValue([
        { id: 'otra', userId: '1', dispositivo: 'PC', cerradaEn: null, ultimoLatido: minutos(1), ultimaInteraccion: minutos(1) },
      ]);
      const r = await entrar(true);
      expect(prisma.sesion.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'otra', cerradaEn: null }, data: expect.objectContaining({ motivoCierre: 'OTRO_DISPOSITIVO' }) }),
      );
      expect(r.accessToken).toBe('fake-jwt-token');
      expect(prisma.sesion.create).toHaveBeenCalledWith({
        data: { userId: '1', dispositivo: 'Celular (app)', ip: '192.168.1.20' },
      });
    });

    it('una sesion vencida (celular apagado) no bloquea: se cierra sola', async () => {
      prisma.sesion.findMany.mockResolvedValue([
        { id: 'muerta', userId: '1', dispositivo: 'Celular (app)', cerradaEn: null, ultimoLatido: minutos(6), ultimaInteraccion: minutos(6) },
      ]);
      const r = await entrar();
      expect(r.accessToken).toBe('fake-jwt-token');
      expect(prisma.sesion.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'muerta', cerradaEn: null }, data: expect.objectContaining({ motivoCierre: 'SIN_SEÑAL' }) }),
      );
    });
  });
});
