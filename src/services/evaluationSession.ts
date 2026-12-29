import { DurableEvaluationWorkflow } from './durableEvaluationWorkflow';
import { SessionEvaluationWorkflow } from './sessionEvaluationWorkflow';
import { googleAuth } from './googleAuth';
import { googleApi } from './googleApi';

export const evaluationWorkflow = new SessionEvaluationWorkflow(
  googleAuth.peekToken,
  googleAuth.subscribeSession,
  token => ({
    fetchContact: id => googleApi.fetchContact(id, token),
    createFollowUpTask: (name, id, comment, months, operationId, dueAt) => googleApi.createFollowUpTask(name, id, comment, months, token, operationId, dueAt),
    updateContactHistory: (contact, history, journal) => googleApi.updateContactHistory(contact, history, token, journal),
    findTasksByMarker: operationId => googleApi.findTasksByMarker(operationId, token, () => {
      if (googleAuth.peekToken() !== token) throw new Error('Session changed');
    }),
  }),
  api => new DurableEvaluationWorkflow(api),
);
