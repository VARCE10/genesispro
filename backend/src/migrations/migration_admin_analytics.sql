-- Migration: Admin Analytics & Tracking
-- Fecha: 2026-04-29
-- Descripcion: Tablas para audit log, descargas APK, analytics de app y visitas web

BEGIN;

-- 1. admin_audit_log — Registro de todas las acciones admin
CREATE TABLE IF NOT EXISTS admin_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id UUID NOT NULL REFERENCES usuarios(id),
  accion VARCHAR(100) NOT NULL, -- 'user_update', 'user_delete', 'password_reset', 'empresario_grant', 'empresario_revoke', 'login', 'send_email'
  entidad VARCHAR(50), -- 'usuario', 'evento', 'suscripcion'
  entidad_id UUID,
  detalles JSONB, -- datos adicionales del cambio
  ip VARCHAR(45),
  user_agent TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_admin_id ON admin_audit_log(admin_id);
CREATE INDEX IF NOT EXISTS idx_audit_created ON admin_audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_accion ON admin_audit_log(accion);

-- 2. descargas_apk — Tracking de descargas
CREATE TABLE IF NOT EXISTS descargas_apk (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ip VARCHAR(45),
  user_agent TEXT,
  referer TEXT,
  plataforma VARCHAR(20), -- 'android', 'ios', 'web'
  version VARCHAR(20) DEFAULT 'v1.9.1',
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_descargas_created ON descargas_apk(created_at DESC);

-- 3. app_analytics — Eventos de la app movil
CREATE TABLE IF NOT EXISTS app_analytics (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  usuario_id UUID REFERENCES usuarios(id) ON DELETE SET NULL,
  evento VARCHAR(50) NOT NULL, -- 'screen_view', 'button_tap', 'feature_use', 'app_open', 'app_close', 'error'
  pantalla VARCHAR(100), -- 'home', 'aves', 'ave_detail', 'combates', 'salud', 'streaming', 'derby', etc
  accion VARCHAR(100), -- 'crear_ave', 'registrar_combate', 'ver_streaming', 'dictado_voz', etc
  datos JSONB, -- metadata extra
  duracion_ms INTEGER, -- tiempo en pantalla
  session_id VARCHAR(50),
  app_version VARCHAR(20),
  plataforma VARCHAR(20), -- 'android', 'ios'
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_analytics_usuario ON app_analytics(usuario_id);
CREATE INDEX IF NOT EXISTS idx_analytics_evento ON app_analytics(evento);
CREATE INDEX IF NOT EXISTS idx_analytics_pantalla ON app_analytics(pantalla);
CREATE INDEX IF NOT EXISTS idx_analytics_created ON app_analytics(created_at DESC);

-- 4. visitas_web — Tracking de visitas a paginas web
CREATE TABLE IF NOT EXISTS visitas_web (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pagina VARCHAR(100) NOT NULL, -- '/instalar', '/landing', '/palenque', '/descargar'
  ip VARCHAR(45),
  user_agent TEXT,
  referer TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_visitas_pagina ON visitas_web(pagina);
CREATE INDEX IF NOT EXISTS idx_visitas_created ON visitas_web(created_at DESC);

COMMIT;
