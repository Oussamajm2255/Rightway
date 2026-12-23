import { NavLink } from 'react-router-dom';

const tabClass = ({ isActive }) => `clients-tab${isActive ? ' active' : ''}`;

function ClientsTabs() {
  return (
    <nav className="clients-tabs" aria-label="Clients">
      <NavLink to="/clients" end className={tabClass}>Magasins</NavLink>
      <NavLink to="/clients/visites" className={tabClass}>Visites</NavLink>
    </nav>
  );
}

export default ClientsTabs;
