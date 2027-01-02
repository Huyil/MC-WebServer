export type BridgeMethod =
  | 'server.handshake'
  | 'world.snapshot'
  | 'world.chunk'
  | 'world.place'
  | 'world.break'
  | 'world.use'
  | 'world.useItem'
  | 'world.createScrollGet'
  | 'world.createScrollSet'
  | 'world.inspect'
  | 'world.entities'
  | 'world.mobs'
  | 'world.attackEntity'
  | 'world.interactEntity'
  | 'world.chunksMap'
  | 'world.chunkClaim'
  | 'world.teleport'
  | 'teams.state'
  | 'teams.create'
  | 'teams.action'
  | 'world.pickup'
  | 'world.ultiminePreview'
  | 'world.ultimineCycleShape'
  | 'world.cameraSync'
  | 'menu.open'
  | 'menu.state'
  | 'menu.transfer'
  | 'menu.action'
  | 'menu.close'
  | 'player.state'
  | 'player.setMode'
  | 'player.setCreative'
  | 'player.give'
  | 'player.selectHotbar'
  | 'player.setHotbarSlot'
  | 'player.pickBlock'
  | 'player.dropItem'
  | 'player.control'
  | 'player.moveTo'
  | 'player.stopMove'
  | 'player.input'
  | 'recipes.catalog'
  | 'recipes.preview'
  | 'recipes.craft'
  | 'ae2.status'
  | 'ae2.items'
  | 'ae2.store'
  | 'ae2.extract'
  | 'ae2.craftGrid'
  | 'ae2.patternPreview'
  | 'ae2.encodePattern'
  | 'ae2.patternProviders'
  | 'ae2.patternTransfer'
  | 'ae2.craftPlan'
  | 'ae2.craftSubmit'
  | 'ae2.craftCancel'
  | 'ae2.priorityGet'
  | 'ae2.prioritySet'
  | 'quests.book'
  | 'quests.completeCheckmark'
  | 'quests.submitItems'
  | 'quests.claimReward'
  | 'quests.collectAllRewards'
  | 'quests.emergencyItems'
  | 'auth.info'
  | 'auth.login'
  | 'auth.restore'
  | 'auth.logout'
  | 'auth.ms.start'
  | 'auth.ms.poll'
  | 'chat.send'
  | 'chat.history'
  | 'session.close'
  | 'admin.status'
  | 'admin.auditLog'
  | 'admin.errorLog'
  | 'admin.clearErrorLog'
  | 'admin.reloadConfig'
  | 'admin.kickSession'
  | 'flux.state'
  | 'flux.configureDevice'
  | 'flux.selectNetwork'
  | 'flux.createNetwork'
  | 'flux.editNetwork'
  | 'flux.deleteNetwork'
  | 'flux.setWireless'
  | 'flux.memberAction'
  | 'flux.batchConfigure'
  | 'flux.disconnectDevices';

export type BridgeEventType =
  | 'server.status'
  | 'world.delta'
  | 'world.entities'
  | 'world.mobs'
  | 'world.players'
  | 'menu.updated'
  | 'player.updated'
  | 'ae2.updated'
  | 'quests.updated'
  | 'chat.message'
  | 'player.teleported'
  | 'player.moved'
  | 'toast';

export interface RpcRequest<P = unknown> {
  kind: 'req';
  id: string;
  sessionId?: string;
  method: BridgeMethod;
  params?: P;
}

export interface RpcError {
  code: string;
  message: string;
  details?: unknown;
}

export interface RpcResponse<R = unknown> {
  kind: 'res';
  id: string;
  ok: boolean;
  data?: R;
  error?: RpcError;
}

export interface RpcEvent<T = unknown> {
  kind: 'event';
  event: BridgeEventType;
  ts: number;
  targetSessionId?: string;
  payload: T;
}

export type RpcFrame = RpcRequest | RpcResponse | RpcEvent;
