import AddAccountForm from './onboarding/AddAccountForm'

function App(): React.JSX.Element {
  return (
    <div className="onboarding">
      <h1>Add your email account</h1>
      <p className="subtitle">Connect an IMAP/SMTP account to get started.</p>
      <AddAccountForm />
    </div>
  )
}

export default App
