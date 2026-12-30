import React from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import Layout from './components/Layout';
import { Spinner } from './components/ui';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Customers from './pages/Customers';
import CustomerDetail from './pages/CustomerDetail';
import Plans from './pages/Plans';
import Billing from './pages/Billing';
import Tickets from './pages/Tickets';
import Network from './pages/Network';
import Jobs from './pages/Jobs';
import Usage from './pages/Usage';
import Reports from './pages/Reports';
import Insights from './pages/Insights';
import DigitalTwin from './pages/DigitalTwin';
import Users from './pages/Users';
import Settings from './pages/Settings';
import Portal from './pages/Portal';
import Leads from './pages/Leads';
import Inventory from './pages/Inventory';
import Finance from './pages/Finance';
import AuditLog from './pages/AuditLog';
import Profile from './pages/Profile';
import InvoicePrint from './pages/InvoicePrint';
import Tenants from './pages/Tenants';
import Ipam from './pages/Ipam';
import Integrations from './pages/Integrations';
import Security from './pages/Security';
import Automation from './pages/Automation';

function Protected({ children, roles }) {
  const { user, loading } = useAuth();
  if (loading) return <Spinner label="Signing you in…" />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role === 'customer') return <Navigate to="/portal" replace />;
  if (roles && !roles.includes(user.role)) return <Navigate to="/" replace />;
  return children;
}

function PortalRoute() {
  const { user, loading } = useAuth();
  if (loading) return <Spinner label="Loading your account…" />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== 'customer') return <Navigate to="/" replace />;
  return <Portal />;
}

export default function App() {
  const { user } = useAuth();
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to={user.role === 'customer' ? '/portal' : '/'} replace /> : <Login />} />
      <Route path="/portal" element={<PortalRoute />} />
      <Route path="/billing/invoice/:id" element={<Protected><InvoicePrint /></Protected>} />
      <Route element={<Protected><Layout /></Protected>}>
        <Route index element={<Dashboard />} />
        <Route path="/customers" element={<Customers />} />
        <Route path="/customers/:id" element={<CustomerDetail />} />
        <Route path="/plans" element={<Protected roles={['admin', 'manager']}><Plans /></Protected>} />
        <Route path="/billing" element={<Billing />} />
        <Route path="/tickets" element={<Tickets />} />
        <Route path="/network" element={<Protected roles={['admin', 'manager', 'technician']}><Network /></Protected>} />
        <Route path="/jobs" element={<Jobs />} />
        <Route path="/usage" element={<Protected roles={['admin', 'manager']}><Usage /></Protected>} />
        <Route path="/reports" element={<Protected roles={['admin', 'manager']}><Reports /></Protected>} />
        <Route path="/insights" element={<Protected roles={['admin', 'manager']}><Insights /></Protected>} />
        <Route path="/twin" element={<Protected roles={['admin', 'manager', 'technician']}><DigitalTwin /></Protected>} />
        <Route path="/users" element={<Protected roles={['admin']}><Users /></Protected>} />
        <Route path="/settings" element={<Protected roles={['admin', 'manager']}><Settings /></Protected>} />
        <Route path="/leads" element={<Protected roles={['admin', 'manager', 'support']}><Leads /></Protected>} />
        <Route path="/inventory" element={<Protected roles={['admin', 'manager', 'technician']}><Inventory /></Protected>} />
        <Route path="/finance" element={<Protected roles={['admin', 'manager']}><Finance /></Protected>} />
        <Route path="/audit" element={<Protected roles={['admin', 'manager']}><AuditLog /></Protected>} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/tenants" element={<Tenants />} />
        <Route path="/ipam" element={<Ipam />} />
        <Route path="/integrations" element={<Integrations />} />
        <Route path="/security" element={<Security />} />
        <Route path="/automation" element={<Automation />} />
      </Route>
      <Route path="*" element={<Navigate to={user ? (user.role === 'customer' ? '/portal' : '/') : '/login'} replace />} />
    </Routes>
  );
}
