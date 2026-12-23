import AuthLayout from '../components/AuthLayout'
import AuthForm from '../components/AuthForm'
export default function LoginPage() { return <AuthLayout eyebrow="Your space is ready" title="Welcome back." description="Sign in to pick up right where you left off."><AuthForm mode="login" /></AuthLayout> }
