import { useState, type FormEvent } from 'react'
import { Eye, EyeOff, ArrowRight, LoaderCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { createUserWithEmailAndPassword, sendPasswordResetEmail, signInWithEmailAndPassword, updateProfile } from 'firebase/auth'
import { auth, firebaseConfigured, firebaseSetupMessage } from '../lib/firebase'

type Mode = 'login' | 'signup' | 'reset'

export default function AuthForm({ mode }: { mode: Mode }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setError(''); setSuccess('')
    if (!firebaseConfigured || !auth) { setError(firebaseSetupMessage); return }
    setBusy(true)
    try {
      if (mode === 'signup') {
        const credential = await createUserWithEmailAndPassword(auth, email.trim(), password)
        if (name.trim()) await updateProfile(credential.user, { displayName: name.trim() })
      } else if (mode === 'login') {
        await signInWithEmailAndPassword(auth, email.trim(), password)
      } else {
        await sendPasswordResetEmail(auth, email.trim())
        setSuccess('If an account exists for that address, a reset link is on its way.')
      }
    } catch (err) {
      const code = (err as { code?: string }).code
      const messages: Record<string, string> = {
        'auth/invalid-email': 'Enter a valid email address.',
        'auth/user-not-found': 'No account was found with that email.',
        'auth/wrong-password': 'That password does not match this account.',
        'auth/invalid-credential': 'Email or password is incorrect.',
        'auth/email-already-in-use': 'An account with this email already exists.',
        'auth/weak-password': 'Use a password with at least 6 characters.',
        'auth/too-many-requests': 'Too many attempts. Please wait a moment and try again.',
      }
      setError(messages[code ?? ''] ?? 'Something went wrong. Please try again.')
    } finally { setBusy(false) }
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      {mode === 'signup' && <label className="field"><span>Your name</span><input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Alex Morgan" required /></label>}
      <label className="field"><span>Email address</span><input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" required /></label>
      {mode !== 'reset' && <label className="field"><span>Password</span><span className="password-wrap"><input type={showPassword ? 'text' : 'password'} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="At least 6 characters" minLength={6} required /><button className="visibility-button" type="button" onClick={() => setShowPassword((v) => !v)} aria-label={showPassword ? 'Hide password' : 'Show password'}>{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></span></label>}
      {mode === 'login' && <div className="forgot-row"><span>Welcome back</span><Link to="/forgot-password">Forgot password?</Link></div>}
      {error && <p className="form-message error-message" role="alert">{error}</p>}
      {success && <p className="form-message success-message" role="status">{success}</p>}
      <button className="submit-button" type="submit" disabled={busy}>{busy ? <LoaderCircle className="spin" size={17} /> : <>{mode === 'login' ? 'Sign in' : mode === 'signup' ? 'Create account' : 'Send reset link'}<ArrowRight size={17} /></>}</button>
      {mode === 'login' && <p className="switch-copy">New to Northstar? <Link to="/signup">Create an account</Link></p>}
      {mode === 'signup' && <p className="switch-copy">Already have an account? <Link to="/login">Sign in</Link></p>}
      {mode === 'reset' && <p className="switch-copy"><Link to="/login">Back to sign in</Link></p>}
      {mode === 'signup' && <p className="legal-copy">By creating an account, you agree to our <a href="#terms">Terms</a> and <a href="#privacy">Privacy Policy</a>.</p>}
    </form>
  )
}
