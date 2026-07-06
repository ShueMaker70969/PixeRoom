# Use Last-Write-Wins Drawing Conflicts

When multiple participants draw the same pixel at nearly the same time, the room accepts the change that arrives later as the current pixel color. This keeps the collaborative model lightweight for login-free rooms and avoids locks, ownership rules, or complex merge behavior that would slow down the MVP.