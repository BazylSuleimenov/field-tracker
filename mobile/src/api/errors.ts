// Понятные русские тексты для кодов ошибок RPC (SPEC §6).

export function formatDistance(m: number): string {
  if (m < 1000) return `${Math.round(m)} м`;
  return `${(m / 1000).toFixed(1).replace('.', ',')} км`;
}

export function errorMessage(code: string, details: Record<string, any> = {}): string {
  switch (code) {
    case 'OUT_OF_ZONE':
      return `Вы в ${formatDistance(Number(details.distance_m ?? 0))} от зоны «${details.zone_name ?? ''}». Начать смену можно только в зоне работ.`;
    case 'LOW_ACCURACY':
      return `Слабый сигнал GPS: точность ${details.accuracy_m ?? '?'} м, нужно не хуже ${details.required_m ?? 100} м. Выйдите на открытое место и попробуйте снова.`;
    case 'MOCK_LOCATION':
      return 'Обнаружена подмена местоположения. Отключите приложения для подмены GPS и режим разработчика «фиктивное местоположение».';
    case 'ACTIVE_SHIFT_EXISTS':
      return 'Смена уже идёт.';
    case 'NO_DEVICE':
      return 'Это устройство отвязано: вы вошли на другом телефоне или руководитель сбросил PIN. Войдите заново.';
    case 'DEVICE_REVOKED':
      return 'Это устройство отключено: вы вошли на другом телефоне или руководитель сбросил PIN. Войдите заново.';
    case 'NO_CONSENT':
      return 'Нужно принять согласия на обработку данных.';
    case 'NO_ZONE':
      return 'Вам не назначена зона работ. Обратитесь к руководителю.';
    case 'INACTIVE':
      return 'Учётная запись отключена. Обратитесь к руководителю.';
    case 'BAD_LOCATION':
      return 'Не удалось определить местоположение.';
    case 'NOT_ACTIVE':
    case 'NOT_FOUND':
      return 'Смена уже завершена.';
    case 'AUTH':
      return 'Сессия истекла. Войдите заново.';
    case 'NETWORK':
      return 'Нет связи с сервером. Проверьте интернет и попробуйте снова.';
    default:
      return `Ошибка: ${code}`;
  }
}
