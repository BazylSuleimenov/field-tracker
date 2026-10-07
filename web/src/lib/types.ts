// Строки представлений и таблиц, которые читает панель (SPEC §5, §9).

export type Freshness = 'fresh' | 'stale' | 'no_fix' | 'lost';
export type FaceStatus = 'ok' | 'mismatch' | 'no_face' | 'missing' | 'no_reference' | 'error' | 'pending';
export type ShiftStatus = 'active' | 'closed' | 'auto_closed';
export type Role = 'worker' | 'supervisor' | 'admin';

export interface LastPosition {
  shift_id: string;
  employee_id: string;
  full_name: string;
  tab_number: string;
  zone_name: string | null;
  started_at: string;
  late_minutes: number;
  last_point_at: string | null;
  last_seen_at: string | null;
  face_status: FaceStatus;
  lat: number | null;
  lng: number | null;
  accuracy_m: number | null;
  battery_pct: number | null;
  in_zone: boolean | null;
  freshness: Freshness;
}

export interface ShiftOverview {
  shift_id: string;
  employee_id: string;
  full_name: string;
  tab_number: string;
  zone_id: string | null;
  zone_name: string | null;
  status: ShiftStatus;
  work_date: string;
  started_at: string;
  ended_at: string | null;
  worked_minutes: number | null;
  late_minutes: number;
  early_leave_minutes: number;
  face_status: FaceStatus;
  clock_skew_s: number | null;
  start_distance_m: number | null;
  last_point_at: string | null;
  face_start_status: string | null;
  face_start_similarity: number | null;
  face_start_path: string | null;
  face_start_late: boolean | null;
  face_end_status: string | null;
  face_end_similarity: number | null;
  face_end_path: string | null;
  face_end_late: boolean | null;
  event_counts: Record<string, number>;
  has_violations: boolean;
}

export interface ShiftEvent {
  id: number;
  type: string;
  occurred_at: string;
  payload: Record<string, unknown>;
}

export interface TrackPoint {
  recorded_at: string;
  lat: number;
  lng: number;
  accuracy_m: number | null;
  speed_mps: number | null;
  battery_pct: number | null;
  in_zone: boolean | null;
}

export interface Zone {
  id: string;
  name: string;
  buffer_m: number;
  is_active: boolean;
  geojson: GeoJSON.Polygon;
  employees_count: number;
}

export interface Employee {
  id: string;
  tab_number: string;
  full_name: string;
  role: Role;
  schedule_id: string | null;
  zone_id: string | null;
  supervisor_id: string | null;
  is_active: boolean;
  pd_consent_at: string | null;
  bio_consent_at: string | null;
  created_at: string;
}

export interface Schedule {
  id: string;
  name: string;
  start_time: string;
  end_time: string;
  workdays: number[];
  late_tolerance_min: number;
  early_leave_tolerance_min: number;
  lunch_minutes: number;
}

export interface Device {
  employee_id: string;
  model: string | null;
  os_version: string | null;
  app_version: string | null;
  registered_at: string;
  revoked_at: string | null;
}

export interface TimesheetRow {
  employee_id: string;
  tab_number: string;
  full_name: string;
  day: string;
  codes: string[];
  worked_minutes: number;
  late_minutes: number;
  early_leave_minutes: number;
  shift_ids: string[];
}

export interface FaceReference {
  id: string;
  employee_id: string;
  storage_path: string;
  status: 'pending' | 'approved' | 'rejected' | 'replaced';
  source: 'selfie' | 'admin_upload';
  created_at: string;
}
