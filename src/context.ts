import { store } from './modules/local-storage';
import { GeoService } from './modules/geo-sensor';

export const geo = new GeoService();
export { store };
