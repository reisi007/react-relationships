import { SessionEvaluationWorkflow } from './sessionEvaluationWorkflow';
import { googleAuth } from './googleAuth';
import { googleApi } from './googleApi';

export const evaluationWorkflow = new SessionEvaluationWorkflow(
  googleAuth.peekToken,
  googleAuth.subscribeSession,
  token => ({
    fetchContact: id => googleApi.fetchContact(id, token),
    createFollowUpTask: (name, id, comment, months) => googleApi.createFollowUpTask(name, id, comment, months, token),
    updateContactHistory: (contact, history) => googleApi.updateContactHistory(contact, history, token),
  }),
);
