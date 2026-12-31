import * as vscode from 'vscode';
import type { FeatureRecord, StageId } from '../types';
import { SpecFlowError } from '../util/errors';
import type { Logger } from '../util/logger';

export class ModelClient {
  constructor(private readonly logger: Logger) {}

  async list(): Promise<vscode.LanguageModelChat[]> {
    return vscode.lm.selectChatModels();
  }

  async select(stage?: StageId, feature?: FeatureRecord): Promise<vscode.LanguageModelChat> {
    const config = vscode.workspace.getConfiguration('specflow');
    const perStage = config.get<Record<string, string>>('model.perStage', {});
    const preferred =
      (stage && feature?.model.perStage[stage]) ||
      (stage ? perStage[stage] : undefined) ||
      feature?.model.default ||
      config.get<string>('model.default', '') ||
      '';

    let models = await this.list();
    if (preferred) {
      const exact = models.filter((model) => model.id === preferred);
      if (exact.length > 0) {
        return exact[0];
      }
      this.logger.warn(`Configured model '${preferred}' is unavailable; falling back`);
    }

    const copilot = models.filter((model) => model.vendor === 'copilot');
    if (copilot.length > 0) {
      models = copilot;
    }
    const model = models[0];
    if (!model) {
      throw new SpecFlowError(
        'NO_MODEL',
        'No Copilot language model is available. Sign in to GitHub Copilot and try again.',
      );
    }
    return model;
  }
}
