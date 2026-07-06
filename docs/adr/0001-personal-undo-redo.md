# Use Personal Undo and Redo History

In collaborative rooms, Undo/Redo applies only to the participant's own drawing operations, not to a global room history. This avoids one participant accidentally reverting another participant's later work; if another participant has overwritten a pixel after the original operation, Undo will leave that pixel as-is.