import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Button from 'component/button';
import Card from 'component/common/card';
import { recoverHyperbeamAccount } from 'util/hyperbeamAccount';

export default function UserSignIn() {
  const location = useLocation();
  const navigate = useNavigate();
  const redirect = new URLSearchParams(location.search).get('redirect') || '/';
  const [isPending, setIsPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function handleLogin() {
    setError(null);
    setIsPending(true);
    try {
      const account = await recoverHyperbeamAccount();
      if (!account) {
        setError(__('No account is associated with this browser session.'));
        return;
      }
      navigate(redirect, { replace: true });
      window.location.reload();
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : __('Unable to log in.'));
    } finally {
      setIsPending(false);
    }
  }

  return (
    <div className="main--contained">
      <Card
        title={__('Log In')}
        actions={
          <div>
            {error && <p className="error__text">{error}</p>}
            <div className="section__actions">
              <Button
                button="primary"
                label={isPending ? __('Logging In...') : __('Log In')}
                disabled={isPending}
                onClick={handleLogin}
              />
            </div>
          </div>
        }
      />
    </div>
  );
}
