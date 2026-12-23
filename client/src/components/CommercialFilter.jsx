import { useEffect, useState } from 'react';
import { apiGet } from '../lib/api';

/** Commercial picker for the Super Admin's lists. */
function CommercialFilter({ value, onChange }) {
  const [commercials, setCommercials] = useState([]);

  useEffect(() => {
    apiGet('/users?role=COMMERCIAL').then((d) => setCommercials(d.users)).catch(() => {});
  }, []);

  return (
    <select className="form-input" value={value} aria-label="Commercial" onChange={(e) => onChange(e.target.value)}>
      <option value="">Tous les commerciaux</option>
      {commercials.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}
    </select>
  );
}

export default CommercialFilter;
