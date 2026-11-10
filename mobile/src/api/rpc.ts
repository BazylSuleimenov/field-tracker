// Тонкие типизированные обёртки над RPC (SPEC §6). UI не вызывает supabase напрямую.
import { supabase } from '@/lib/supabase';

export type RpcResult<T> = ({ ok: true } & T) | { ok: false; error: string; details?: Record<string, any> };

export interface WorkerShift {
  id: string;
  status: 'active' | 'closed' | 'auto_closed';
  work_date: string;
  started_at: string;
  ended_at: string | null;
  late_minutes: number;
  early_leave_minutes: number;
  worked_minutes: number | null;
  zone_name: string | null;
}

export interface Profile {
  employee: {
    id: string;
    tab_number: string;
    full_name: string;
    role: 'worker' | 'supervisor' | 'admin';
    is_active: boolean;
    pd_consent: boolean;
    bio_consent: boolean;
  };
  zone: { id: string; name: string; buffer_m: number; center: { lat: number; lng: number } } | null;
  schedule: { name: string; start_time: string; end_time: string; workdays: number[] } | null;
  face_reference_status: 'approved' | 'pending' | 'rejected' | null;
  active_shift: WorkerShift | null;
  /** null — токен не передан; false — устройство отозвано (вход с другого телефона, сброс PIN, отзыв в панели). */
  device_active: boolean | null;
  settings: { min_start_accuracy_m: number; face_retake_max: number };
}

/** Сетевые ошибки и ошибки PostgREST превращаем в общий код NETWORK. */
async function call<T>(fn: string, args: Record<string, unknown> = {}): Promise<RpcResult<T>> {
  try {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) return { ok: false, error: /JWT|auth/i.test(error.message) ? 'AUTH' : 'NETWORK', details: { message: error.message } };
    return data as RpcResult<T>;
  } catch (e) {
    return { ok: false, error: 'NETWORK', details: { message: String((e as Error).message) } };
  }
}

export const getMyProfile = (deviceToken: string | null) =>
  call<Profile>('get_my_profile', deviceToken ? { p_device_token: deviceToken } : {});

export const registerDevice = (installId: string, model: string, os: string, appVersion: string) =>
  call<{ device_token: string }>('register_device', { p_install_id: installId, p_model: model, p_os: os, p_app_version: appVersion });

export const acceptConsent = (kind: 'pd' | 'biometric') => call<object>('accept_consent', { p_kind: kind });

export const submitFaceReference = (storagePath: string) =>
  call<{ reference_id: string; status: string }>('submit_face_reference', { p_storage_path: storagePath });

export interface Fix {
  lat: number;
  lng: number;
  accuracy: number;
  mocked: boolean;
}

export const startShift = (fix: Fix, deviceToken: string, device: Record<string, unknown>) =>
  call<{ shift: WorkerShift }>('start_shift', {
    p_lat: fix.lat,
    p_lng: fix.lng,
    p_accuracy: fix.accuracy,
    p_is_mock: fix.mocked,
    p_device_time: new Date().toISOString(),
    p_device_token: deviceToken,
    p_device: device,
  });

export const endShift = (shiftId: string, fix: Fix | null) =>
  call<{ shift: WorkerShift }>('end_shift', {
    p_shift_id: shiftId,
    p_lat: fix?.lat ?? null,
    p_lng: fix?.lng ?? null,
    p_accuracy: fix?.accuracy ?? null,
    p_is_mock: fix?.mocked ?? false,
  });

export type ClientEvent = 'gps_off' | 'permission_revoked' | 'mock_location' | 'app_restarted';

export const logEvent = (shiftId: string | null, type: ClientEvent, payload: Record<string, unknown> = {}) =>
  call<{ id: number }>('log_event', { p_shift_id: shiftId, p_type: type, p_occurred_at: new Date().toISOString(), p_payload: payload });
