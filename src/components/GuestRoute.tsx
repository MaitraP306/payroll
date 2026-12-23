import { Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'

export default function GuestRoute() {
  const { user, loading } = useAuth()
  if (loading) return <div className="auth-loading" aria-label="Checking your session"><span className="spinner" /></div>
  return user ? <Navigate to="/done" replace /> : <Outlet />
}
