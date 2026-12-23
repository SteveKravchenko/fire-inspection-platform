import type { SyncSite } from '@fip/core';
import { Linking, Platform } from 'react-native';

/** Opens the maps app that comes with the phone, or Google Maps in the browser. */
export function openDirections(site: SyncSite) {
  const target = encodeURIComponent(site.lat !== null && site.lng !== null ? `${site.lat},${site.lng}` : site.address);
  return Linking.openURL(
    Platform.OS === 'ios'
      ? `https://maps.apple.com/?daddr=${target}`
      : `https://www.google.com/maps/dir/?api=1&destination=${target}`,
  );
}
