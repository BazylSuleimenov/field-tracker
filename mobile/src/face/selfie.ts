// Селфи: сжатие, загрузка в Storage, сверка через verify-face и очередь повторов при плохой сети.
// Сотрудник видит только «принято» / «переснимите» — результат сверки ему не сообщается (SPEC §4.3).
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { submitFaceReference } from '@/api/rpc';
import { supabase } from '@/lib/supabase';

export type VerifyStatus = 'accepted' | 'retake' | 'error';
export type SelfieKind = 'start' | 'end';

export interface PendingSelfie {
  employeeId: string;
  shiftId: string;
  kind: SelfieKind;
  attempt: number;
  localPath: string;
  createdAt: number;
}

const QUEUE_KEY = 'ft.pending_selfies';
const MAX_AGE_MS = 24 * 3600 * 1000;
const selfieDir = () => {
  const dir = new Directory(Paths.document, 'selfies');
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
};

/** Сжатие до 640 px по длинной стороне, JPEG 0.7; файл переносится в постоянную папку приложения. */
export async function prepareSelfie(uri: string, width: number, height: number): Promise<string> {
  const ctx = ImageManipulator.manipulate(uri);
  if (height >= width) ctx.resize({ height: Math.min(640, height) });
  else ctx.resize({ width: Math.min(640, width) });
  const rendered = await ctx.renderAsync();
  const saved = await rendered.saveAsync({ compress: 0.7, format: SaveFormat.JPEG });
  const target = new File(selfieDir(), `${Crypto.randomUUID()}.jpg`);
  new File(saved.uri).move(target);
  return target.uri;
}

async function uploadFile(bucket: string, path: string, localPath: string): Promise<'ok' | 'exists' | 'error'> {
  try {
    const bytes = await new File(localPath).arrayBuffer();
    const { error } = await supabase.storage.from(bucket).upload(path, bytes, { contentType: 'image/jpeg', upsert: false });
    if (!error) return 'ok';
    return /exist|duplicate/i.test(error.message) ? 'exists' : 'error';
  } catch {
    return 'error';
  }
}

function deleteLocal(localPath: string) {
  try {
    const f = new File(localPath);
    if (f.exists) f.delete();
  } catch {
    // не страшно: файл удалится вместе с данными приложения
  }
}

/** Загрузить селфи смены и отправить на сверку. */
export async function uploadAndVerify(item: PendingSelfie): Promise<VerifyStatus> {
  const storagePath = `${item.employeeId}/${item.shiftId}_${item.kind}_${item.attempt}.jpg`;
  const up = await uploadFile('selfies', storagePath, item.localPath);
  if (up === 'error') return 'error';
  try {
    const { data, error } = await supabase.functions.invoke('verify-face', {
      body: { shift_id: item.shiftId, kind: item.kind, storage_path: storagePath },
    });
    if (error) {
      const status = (error as { context?: Response }).context?.status ?? 0;
      // 4xx (кроме 401) — повторять бессмысленно: фото загружено, супервайзер увидит его в панели
      return status >= 400 && status < 500 && status !== 401 ? 'accepted' : 'error';
    }
    const s = (data as { status?: string })?.status;
    return s === 'retake' || s === 'error' ? s : 'accepted';
  } catch {
    return 'error';
  }
}

async function readQueue(): Promise<PendingSelfie[]> {
  try {
    return JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) ?? '[]');
  } catch {
    return [];
  }
}
const writeQueue = (q: PendingSelfie[]) => AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(q));

export async function enqueue(item: PendingSelfie) {
  const q = await readQueue();
  q.push(item);
  await writeQueue(q);
}

export async function pendingCount(): Promise<number> {
  return (await readQueue()).length;
}

/** Повторная отправка неотправленных селфи (при открытии приложения и при появлении сети). */
let flushing = false;
export async function flushPending(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    const q = await readQueue();
    const rest: PendingSelfie[] = [];
    for (const item of q) {
      if (Date.now() - item.createdAt > MAX_AGE_MS) {
        deleteLocal(item.localPath);
        continue;
      }
      const status = await uploadAndVerify(item);
      if (status === 'error') rest.push(item);
      else deleteLocal(item.localPath);
    }
    await writeQueue(rest);
  } finally {
    flushing = false;
  }
}

/** Отправка с первой попытки; при сетевой ошибке — в очередь. */
export async function sendSelfie(item: PendingSelfie): Promise<VerifyStatus> {
  const status = await uploadAndVerify(item);
  if (status === 'error') await enqueue(item);
  else if (status === 'accepted') deleteLocal(item.localPath);
  return status;
}

export function discardLocal(localPath: string) {
  deleteLocal(localPath);
}

/** Эталонное фото: загрузка в face-references/{uid}/ и заявка на утверждение. */
export async function submitReference(employeeId: string, localPath: string): Promise<{ ok: boolean; message?: string }> {
  const path = `${employeeId}/${Crypto.randomUUID()}.jpg`;
  const up = await uploadFile('face-references', path, localPath);
  if (up === 'error') return { ok: false, message: 'Не удалось загрузить фото. Проверьте интернет.' };
  const res = await submitFaceReference(path);
  if (!res.ok) return { ok: false, message: res.error === 'NETWORK' ? 'Нет связи с сервером.' : `Ошибка: ${res.error}` };
  deleteLocal(localPath);
  return { ok: true };
}
