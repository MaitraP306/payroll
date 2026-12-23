import AuthLayout from '../components/AuthLayout'
import AuthForm from '../components/AuthForm'
export default function ForgotPasswordPage() { return <AuthLayout eyebrow="No worries" title="Reset your password." description="Enter the email address linked to your account. We’ll send you a reset link."><AuthForm mode="reset" /></AuthLayout> }
