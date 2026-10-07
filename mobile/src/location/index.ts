import { TraccarProvider } from './TraccarProvider';
import type { LocationProvider } from './LocationProvider';

// Единственное место, где выбирается реализация трекинга.
export const locationProvider: LocationProvider = TraccarProvider;
export type { LocationProvider };
