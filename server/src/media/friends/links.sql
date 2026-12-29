select case when requester_id=$1::uuid then recipient_id else requester_id end peer,
    case when accepted_at is not null then 'friends' when requester_id=$1::uuid then 'outgoing' else 'incoming' end status
    from friendships where requester_id=$1::uuid or recipient_id=$1::uuid
    union all select blocked_id,'blocked' from user_blocks where blocker_id=$1::uuid
