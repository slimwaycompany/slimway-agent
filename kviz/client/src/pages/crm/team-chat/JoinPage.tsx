import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { apiFetch } from './helpers';

export default function TeamChatJoinPage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  useEffect(() => {
    if (!token) { navigate('/team-chat', { replace: true }); return; }
    apiFetch(`/kviz/api/team-chat/join/${token}`)
      .then(({ ok, data }) => {
        if (ok && (data as { chat_id?: string }).chat_id)
          navigate(`/team-chat?chat_id=${(data as { chat_id: string }).chat_id}`, { replace: true });
        else
          navigate('/team-chat', { replace: true });
      })
      .catch(() => navigate('/team-chat', { replace: true }));
  }, [token, navigate]);
  return null;
}
