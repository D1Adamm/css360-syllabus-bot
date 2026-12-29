import { getJson, sendJson } from './httpClient';

/** Where a trained version is on its way from the training computer to the class server. */
export interface ModelDelivery {
  /**
   * none: no version waits to be given to the class. expected: trained a moment
   * ago, nothing here yet. missing: nothing came. stopped: part of it came.
   */
  state:
    | 'none'
    | 'expected'
    | 'missing'
    | 'receiving'
    | 'stopped'
    | 'received'
    | 'installing'
    | 'installed'
    | 'failed';
  version: string | null;
  reason: 'damaged' | 'unsupported' | 'no_space' | 'no_base_model' | 'install_failed' | 'not_offered' | null;
  /** Holding off while students are using the site. */
  waiting: boolean;
  /** Everything is on the server, so installing can be tried again from here. */
  canRetry: boolean;
  received: number;
  total: number;
}

const path = (courseId: string) => `/courses/${encodeURIComponent(courseId)}/model-delivery`;

export const fetchModelDelivery = (courseId: string) =>
  getJson<ModelDelivery>(path(courseId), 'Where the model is could not be loaded.');

export const retryModelDelivery = (courseId: string) =>
  sendJson<ModelDelivery>('POST', `${path(courseId)}/retry`, undefined, 'Installing could not be started.');

/** What is happening, or what went wrong and what to do about it. */
export function describeDelivery(delivery: ModelDelivery): string {
  switch (delivery.state) {
    case 'expected':
      return 'It is trained and about to be sent here. This happens by itself.';
    case 'receiving':
      return `It is on its way here, ${percent(delivery)}% has arrived. This happens by itself.`;
    case 'received':
      return delivery.waiting
        ? 'It has arrived. It is installed as soon as the class is quiet, because students go first.'
        : 'It has arrived and is about to be installed.';
    case 'installing':
      return 'It is being installed. This takes a few minutes, and you can close the page.';
    case 'stopped':
      return `Sending it stopped at ${percent(delivery)}%.`;
    case 'failed':
      return REASONS[delivery.reason ?? 'install_failed'];
    case 'installed':
      return 'It is installed, but the class server is not offering it.';
    default:
      return 'It is trained, but it has not arrived here.';
  }
}

/** Sending it again helps, which the training line does without training again. */
export function needsSending({ state, reason, canRetry }: ModelDelivery): boolean {
  return state === 'missing' || state === 'stopped' || (state === 'failed' && !canRetry && reason !== 'unsupported');
}

const REASONS: Record<NonNullable<ModelDelivery['reason']>, string> = {
  damaged: 'It was damaged on the way, so it was not installed.',
  unsupported: 'The class server cannot use these files, so nothing was installed.',
  no_space: 'The class server is almost full, so there is no room for it. Free some space there first.',
  no_base_model: 'The class server does not have the base model this version was trained on.',
  install_failed: 'It arrived, but installing it did not work.',
  not_offered: 'It is installed, but the class server is not offering it.',
};

function percent({ received, total }: ModelDelivery): number {
  return total > 0 ? Math.floor((received / total) * 100) : 0;
}
