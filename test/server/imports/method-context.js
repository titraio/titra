import { DDP } from 'meteor/ddp'

export function asUser(userId, action) {
  // Some shared helpers call Meteor.userAsync()/userId(), not this.userId.
  // Provide the method context normally installed by the DDP server.
  return DDP._CurrentMethodInvocation.withValue({ userId }, action)
}
