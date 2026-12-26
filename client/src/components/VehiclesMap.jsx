import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import L from 'leaflet';
import { CircleMarker, MapContainer, Marker, Polyline, Popup, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import { routeSections, vehicleName } from '../lib/vehicles';
import { VehicleEvent } from './VehicleEvents';
import VehiclePin from './VehiclePin';
import 'leaflet/dist/leaflet.css';

const TUNIS = [36.8065, 10.1815];
const CLOSE_ZOOM = 15;
const FAR_ZOOM = 12; // below it the cars are drawn smaller
const GLIDE_MS = 1500;
const MAX_GLIDE_MS = 12_000;
const LATE_MS = 30_000;
const JUMP_M = 3000; // further than this, a glide would cross the map
// Space for the cars, their names and the buttons around the points shown
const ROOM = { paddingTopLeft: [64, 104], paddingBottomRight: [64, 104] };
const roomAbove = (covered) => ({ paddingTopLeft: [48, 96], paddingBottomRight: [48, covered + 56] });
const TILES = { updateWhenIdle: false }; // keep loading while the map follows a car, also on phones
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';

/**
 * A car takes about as long to glide to a new position as it took to drive there: seen on the map, it never stops on
 * the way. After a longer silence it catches up quickly.
 */
function useGlideMs(time) {
  const last = useRef(time);
  const glide = useRef(GLIDE_MS);
  if (time !== last.current) {
    const gap = new Date(time) - new Date(last.current);
    glide.current = gap > GLIDE_MS && gap < LATE_MS ? Math.min(gap, MAX_GLIDE_MS) : GLIDE_MS;
    last.current = time;
  }
  return glide.current;
}

function VehicleMarker({ vehicle, state, selected, instant, onSelect }) {
  const marker = useRef(null);
  const { latitude, longitude } = vehicle;
  const [start] = useState([latitude, longitude]); // moved by the effect below, not by React
  const glideMs = useGlideMs(vehicle.recorded_at);
  const { model, plate } = vehicleName(vehicle);
  // Leaflet moves this element, React draws inside it
  const [box] = useState(() => document.createElement('div'));
  const [icon] = useState(() => L.divIcon({ className: '', html: box, iconSize: [84, 84], iconAnchor: [42, 42] }));

  useEffect(() => {
    const from = marker.current.getLatLng();
    const to = L.latLng(latitude, longitude);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (instant || still || document.hidden || from.distanceTo(to) > JUMP_M) {
      marker.current.setLatLng(to);
      return undefined;
    }
    const began = performance.now();
    let frame = requestAnimationFrame(function step(time) {
      const part = Math.min(1, Math.max(0, (time - began) / glideMs));
      marker.current.setLatLng([from.lat + (to.lat - from.lat) * part, from.lng + (to.lng - from.lng) * part]);
      if (part < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [latitude, longitude, instant]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <Marker ref={marker} position={start} icon={icon} title={`${model} ${plate || ''}`} zIndexOffset={selected ? 1000 : 0}
        riseOnHover eventHandlers={{ click: onSelect }} />
      {createPortal(<VehiclePin vehicle={vehicle} state={state} selected={selected} />, box)}
    </>
  );
}

const SECTION_STYLES = {
  normal: { color: '#047857', weight: 4 },
  fast: { color: '#DC2626', weight: 5 },
  silent: { color: '#475569', weight: 3, dashArray: '4 8' },
};

function stopIcon(stop, number) {
  const kind = stop.visits.length ? 'scanned' : stop.unscanned_store ? 'unscanned' : '';
  return L.divIcon({ className: '', html: `<span class="stop-pin ${kind}">${number}</span>`, iconSize: [26, 26], iconAnchor: [13, 13] });
}

const RouteLayer = memo(function RouteLayer({ day }) {
  const sections = useMemo(() => routeSections(day), [day]);
  return (
    <>
      <Polyline positions={day.points.map((p) => [p.latitude, p.longitude])} color="#fff" weight={8} opacity={0.9} interactive={false} />
      {sections.map((s, i) => <Polyline key={i} positions={s.line} {...SECTION_STYLES[s.kind]} interactive={false} />)}
      {day.stops.map((stop, i) => (
        <Marker key={stop.from} position={[stop.latitude, stop.longitude]} icon={stopIcon(stop, i + 1)}>
          <Popup><VehicleEvent event={{ type: 'STOP', ...stop }} /></Popup>
        </Marker>
      ))}
    </>
  );
});

const StoresLayer = memo(function StoresLayer({ stores }) {
  return stores.map((s) => (
    <CircleMarker key={s.id} center={[s.latitude, s.longitude]} radius={6} color="#fff" weight={2} fillColor="#B45309" fillOpacity={1}>
      <Tooltip direction="top"><strong>{s.name}</strong><br />{s.commercial_name}</Tooltip>
    </CircleMarker>
  ));
});

/** Moves the map when the page asks for new points, and keeps a followed car in the centre of what the sheet leaves visible. */
function Camera({ camera, followed, covered, onDrag }) {
  const map = useMap();
  const markFar = () => map.getContainer().classList.toggle('far', map.getZoom() < FAR_ZOOM);
  useMapEvents({ dragstart: onDrag, zoomend: markFar });
  useEffect(() => { markFar(); }, [map]); // eslint-disable-line react-hooks/exhaustive-deps -- what an effect returns is called when leaving

  const centreOn = (point, zoom) => map.unproject(map.project(point, zoom).add([0, covered / 2]), zoom);

  const shown = useRef(null);
  const touched = useRef(false); // moved by hand since
  useEffect(() => {
    const box = map.getContainer();
    const touch = () => { touched.current = true; };
    box.addEventListener('touchstart', touch, { passive: true });
    return () => box.removeEventListener('touchstart', touch);
  }, [map]);

  useEffect(() => {
    if (!camera?.points.length) return;
    const isNew = camera !== shown.current;
    if (!isNew && (touched.current || followed)) return; // only the sheet moved
    shown.current = camera;
    touched.current = false;
    if (camera.points.length === 1) {
      const zoom = Math.max(map.getZoom(), CLOSE_ZOOM);
      map.setView(centreOn(camera.points[0], zoom), zoom);
    } else {
      map.fitBounds(camera.points, { ...(covered ? roomAbove(covered) : ROOM), maxZoom: CLOSE_ZOOM });
    }
  }, [camera, covered, map]); // eslint-disable-line react-hooks/exhaustive-deps

  const glideMs = useGlideMs(followed?.recorded_at);
  const lat = followed?.latitude;
  const lng = followed?.longitude;
  useEffect(() => {
    if (lat !== undefined) map.panTo(centreOn([lat, lng], map.getZoom()), { duration: glideMs / 1000, easeLinearity: 1 });
  }, [lat, lng, covered, map]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}

/**
 * vehicles: [{ vehicle, state }] to show, `instant` without gliding to a new position. day: route to draw. focus: event to point at.
 * camera: { points } to move to, a new object each time. covered: pixels hidden at the bottom.
 */
function VehiclesMap({ vehicles, instant, selectedId, onSelect, day, focus, stores, camera, followed, covered, onDrag }) {
  const [satellite, setSatellite] = useState(false);
  const [showStores, setShowStores] = useState(false);

  return (
    <>
      <MapContainer center={TUNIS} zoom={11} maxZoom={19} className="vehicles-leaflet">
        {satellite ? (
          <>
            <TileLayer {...TILES} key="photo" url={`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`} maxNativeZoom={18} maxZoom={19}
              attribution="Images &copy; Esri, Maxar, Earthstar Geographics" />
            <TileLayer {...TILES} key="roads" url={`${ESRI}/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}`} maxNativeZoom={18} maxZoom={19} />
            <TileLayer {...TILES} key="names" url={`${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`} maxNativeZoom={18} maxZoom={19} />
          </>
        ) : (
          <TileLayer {...TILES} key="plan" url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" maxZoom={19}
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' />
        )}
        {showStores && <StoresLayer stores={stores} />}
        {day && <RouteLayer day={day} />}
        {focus && (
          <CircleMarker key={focus.from} center={[focus.latitude, focus.longitude]} radius={16} color="#0B3B2E" weight={3}
            fillColor="#F59E0B" fillOpacity={0.35} />
        )}
        {vehicles.map(({ vehicle, state }) => (
          <VehicleMarker key={vehicle.id} vehicle={vehicle} state={state} selected={vehicle.id === selectedId}
            instant={instant} onSelect={() => onSelect(vehicle.id)} />
        ))}
        <Camera camera={camera} followed={followed} covered={covered} onDrag={onDrag} />
      </MapContainer>

      <div className="vehicles-map-tools">
        <div className="map-switch" role="group" aria-label="Fond de carte">
          <button type="button" aria-pressed={!satellite} onClick={() => setSatellite(false)}>Plan</button>
          <button type="button" aria-pressed={satellite} onClick={() => setSatellite(true)}>Satellite</button>
        </div>
        <div className="map-switch">
          <button type="button" aria-pressed={showStores} onClick={() => setShowStores(!showStores)}>Magasins</button>
        </div>
      </div>
    </>
  );
}

export default VehiclesMap;
