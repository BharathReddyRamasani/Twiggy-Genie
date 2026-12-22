import type { EtaEstimate } from '@twiggy/contracts';

export interface Coordinates {
  lat: number;
  lng: number;
}

/**
 * Reference city centroids derived from the 6 challenge dataset cities.
 * Used ONLY as an explicitly-flagged approximate fallback when the user profile
 * does not supply exact delivery coordinates.
 */
export const CITY_CENTROIDS: Readonly<Record<string, Coordinates>> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  bangalore: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  chennai: { lat: 13.0827, lng: 80.2707 },
  pune: { lat: 18.5204, lng: 73.8567 },
};

export interface EtaPolicy {
  travelSpeedKmh: number;
  handlingBufferMinutes: number;
  roadFactor: number; // straight-line to road approximation multiplier
}

export const DEFAULT_ETA_POLICY: EtaPolicy = {
  travelSpeedKmh: 25,
  handlingBufferMinutes: 8,
  roadFactor: 1.25,
};

export function haversineDistanceKm(a: Coordinates, b: Coordinates): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h =
    sinDLat * sinDLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinDLng * sinDLng;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function resolveCustomerCoordinates(profile: {
  city: string;
  delivery_lat: number | null;
  delivery_lng: number | null;
}): { coords: Coordinates; isApproximate: boolean } {
  if (
    typeof profile.delivery_lat === 'number' &&
    typeof profile.delivery_lng === 'number' &&
    Number.isFinite(profile.delivery_lat) &&
    Number.isFinite(profile.delivery_lng)
  ) {
    return {
      coords: { lat: profile.delivery_lat, lng: profile.delivery_lng },
      isApproximate: false,
    };
  }
  const centroid = CITY_CENTROIDS[profile.city.trim().toLowerCase()];
  if (centroid) {
    return { coords: centroid, isApproximate: true };
  }
  // Last-resort fallback for unknown city: use zero travel offset flagged approximate
  return { coords: { lat: NaN, lng: NaN }, isApproximate: true };
}

export function calculateEta(
  prepMinutes: number,
  restaurantCoords: Coordinates,
  customer: { city: string; delivery_lat: number | null; delivery_lng: number | null },
  policy: EtaPolicy = DEFAULT_ETA_POLICY
): EtaEstimate {
  const { coords, isApproximate } = resolveCustomerCoordinates(customer);
  let distanceKm = 0;
  let travelMinutes = 0;

  if (Number.isFinite(coords.lat) && Number.isFinite(coords.lng)) {
    const rawKm = haversineDistanceKm(restaurantCoords, coords);
    distanceKm = Math.round(rawKm * policy.roadFactor * 100) / 100;
    travelMinutes = Math.max(
      1,
      Math.ceil((distanceKm / Math.max(1, policy.travelSpeedKmh)) * 60)
    );
  } else {
    distanceKm = 0;
    travelMinutes = 12;
  }

  const safePrep = Math.max(0, Math.round(prepMinutes));
  const buffer = Math.max(0, Math.round(policy.handlingBufferMinutes));
  const etaMinutes = safePrep + travelMinutes + buffer;
  const approxSuffix = isApproximate ? ' (approx.)' : '';

  return {
    eta_minutes: etaMinutes,
    prep_minutes: safePrep,
    travel_minutes: travelMinutes,
    buffer_minutes: buffer,
    distance_km: distanceKm,
    eta_is_approximate: isApproximate,
    label: `${etaMinutes} mins${approxSuffix}`,
  };
}
