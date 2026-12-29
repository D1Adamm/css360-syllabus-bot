import { useState } from 'react';
import { useModelDelivery } from '../../hooks/useModelDelivery';
import { installCommands, startCommand, type TrainingView } from '../../lib/courseTraining';
import { describeDelivery, needsSending, type ModelDelivery } from '../../lib/modelDelivery';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Command } from './Command';

const UNDER_WAY: ModelDelivery['state'][] = ['expected', 'receiving', 'received', 'installing'];

/**
 * The new version on its way to the class server. Nothing to do while it goes
 * well. When it does not, what happened and the one thing that helps.
 */
export function InstallModel({
  courseId,
  version,
  view,
  netId,
  onInstalled,
}: {
  courseId: string;
  version: string;
  view: TrainingView;
  netId: string | null;
  onInstalled: () => void;
}) {
  const { delivery, unreachable, justInstalled, tryAgain } = useModelDelivery(courseId, onInstalled);
  const [busy, setBusy] = useState(false);

  if (!delivery) {
    return <p role="status">{unreachable ? 'The page lost touch with the class server.' : 'Looking for the model…'}</p>;
  }
  if (justInstalled) {
    return <p role="status">It is installed.</p>;
  }
  const underWay = UNDER_WAY.includes(delivery.state);
  return (
    <>
      <p role="status">{unreachable ? 'The page lost touch with the class server.' : describeDelivery(delivery)}</p>
      {delivery.state === 'receiving' && (
        <progress className="delivery" aria-label="Arrived" max={delivery.total} value={delivery.received} />
      )}
      {needsSending(delivery) && (
        <>
          <p>Paste this into Terminal again. It sends the model without training again.</p>
          <Command label="send the model">{startCommand(courseId, netId)}</Command>
        </>
      )}
      {delivery.canRetry && (
        <Button
          variant="secondary"
          loading={busy}
          onClick={() => {
            setBusy(true);
            void tryAgain().finally(() => setBusy(false));
          }}
        >
          Try again
        </Button>
      )}
      {!underWay && (
        <details className="more">
          <summary>
            <Icon name="next" size={16} />
            Install it by hand
          </summary>
          <div className="more__body">
            <p>
              Copy the trained folder <code>{view.ready?.artifactRef}</code> to{' '}
              <code>{`~/model_artifacts/${courseId}/${version}/adapter`}</code> on the class server.
              Then type these there, one at a time.
            </p>
            {installCommands(courseId, version, view.ready?.baseModel).map((command, index) => (
              <Command key={command} label={['install the model', 'connect it to the course'][index]!}>
                {command}
              </Command>
            ))}
          </div>
        </details>
      )}
    </>
  );
}
