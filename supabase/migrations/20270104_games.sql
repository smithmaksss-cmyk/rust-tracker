-- В какую другую игру играет и с какого времени. title null: ещё не проверяли; title_min: начало не застали, время «больше»
alter table tracker.players add column title text, add column title_since timestamptz, add column title_min boolean not null default false;
