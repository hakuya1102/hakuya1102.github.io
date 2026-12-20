import * as Leaflet from 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet-src.esm.js';

function initTravelMaps() {
  const OSM_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  document.querySelectorAll('.travel-leaflet-map').forEach((el) => {
    if (el.dataset.initialized) return;
    el.dataset.initialized = 'true';

    let places = [];
    try {
      places = JSON.parse(el.dataset.places || '[]');
    } catch (_) {
      return;
    }
    if (!Array.isArray(places) || places.length === 0) return;

    const showRoute = el.dataset.route === 'true';
    const customZoom = parseInt(el.dataset.zoom, 10);

    const map = Leaflet.map(el, { scrollWheelZoom: false });
    Leaflet.tileLayer(OSM_TILES, {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    const coords = [];
    places.forEach((p, idx) => {
      const lat = Number(p.lat);
      const lng = Number(p.lng);
      if (Number.isNaN(lat) || Number.isNaN(lng)) return;
      coords.push([lat, lng]);

      const icon = Leaflet.divIcon({
        className: '',
        html: `<div class="travel-map-pin">${idx + 1}</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13],
        popupAnchor: [0, -14],
      });

      const gmapsUrl =
        p.maps ||
        `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
          (p.name ? p.name + ' ' : '') + lat + ',' + lng
        )}`;

      const popupEl = document.createElement('div');
      const titleEl = document.createElement('div');
      titleEl.className = 'travel-map-popup-title';
      titleEl.textContent = `${idx + 1}. ${p.name || 'Stop'}`;
      popupEl.appendChild(titleEl);

      if (p.note) {
        const noteEl = document.createElement('div');
        noteEl.className = 'travel-map-popup-note';
        noteEl.textContent = p.note;
        popupEl.appendChild(noteEl);
      }

      const linkEl = document.createElement('a');
      linkEl.className = 'travel-map-popup-link';
      linkEl.href = gmapsUrl;
      linkEl.target = '_blank';
      linkEl.rel = 'noopener noreferrer';
      linkEl.textContent = 'Open in Google Maps ↗';
      popupEl.appendChild(linkEl);

      Leaflet.marker([lat, lng], { icon }).addTo(map).bindPopup(popupEl);
    });

    if (showRoute && coords.length > 1) {
      Leaflet.polyline(coords, {
        color: '#38bdf8',
        weight: 3,
        opacity: 0.85,
        dashArray: '6, 8',
      }).addTo(map);
    }

    if (coords.length === 1) {
      map.setView(coords[0], Number.isNaN(customZoom) ? 14 : customZoom);
    } else if (coords.length > 1) {
      map.fitBounds(Leaflet.latLngBounds(coords), {
        padding: [36, 36],
        maxZoom: Number.isNaN(customZoom) ? 15 : customZoom,
      });
    }
  });
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', initTravelMaps);
} else {
  initTravelMaps();
}
