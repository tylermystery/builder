// Pages taken off tylersmysterytours.com, kept for their wording. Nothing here is published.
// Their addresses now lead to the activities' own pages (see `redirects` in ../tylers-mystery-tours.mjs).
// To bring one back, move it into `pages` there and remove its redirect.
//
// Archived 2026-12-29: Murder Mystery (including the 75-minute virtual version) and Fort Battles.
export const archivedPages = ({ NAME, img, animated, list, activity }) => [
    { path: 'murder-mystery', photo: 'murder-mystery', title: `Murder Mystery — ${NAME}`, description: 'An interactive murder mystery with embedded actors, guest roles and puzzles, in person or virtual. A challenging, collaborative team-building or social event.',
        body: activity({ photo: img('murder-mystery', 'A big group playfully striking dramatic poses at a murder mystery party', 'fetchpriority="high"'), title: 'Murder Mystery', body: `
        <h2>The perfect team-building or social event: challenging, collaborative, competitive, and drinking-friendly!</h2>
        <p><strong>Murder Mystery IRL</strong> (2 hours) – An interactive murder mystery puzzle with:</p>${list(['Embedded actors', 'Guest roles and dossiers', 'Simple to complex social logic puzzles', 'Physical interactive components (similar to escape rooms)', 'Surprises along the way!'])}
        <p>Guests can get as involved as they’d like, or just sit back and enjoy the party — our Murder Mystery is easily customizable for your group. Add-ons can include an integrated meal, cocktail bar, and prizes.</p>
        <p><strong>Virtual Murder Mystery</strong> (75 minutes) – A virtual variant of our Murder Mystery, comprised of:</p>${list(['Team collaboration', 'Simple to complex social logic puzzles', 'Physical clues throughout a virtual mansion', 'An unfolding storyline with embedded actors'])}` }) },
    { path: 'fort-battles', photo: 'fort-battles-still', title: `Fort Battles — ${NAME}`, description: 'Dodgeball with a purpose: teams build cardboard forts, then try to knock down the other side’s. Team building, strategy and friendly competition for dozens of players.',
        body: activity({ photo: animated('fort-battles', 'Teams defending cardboard box forts on a sports field', 'fetchpriority="high"'), title: 'Fort Battles', body: `
        <h2>The General Idea</h2><p>Dodgeball with a purpose! This game is a fun — and almost unreasonably entertaining — combination of:</p>${list(['Team Building and Collaboration', 'Planning and Real-time Strategy', 'Friendly Competition'])}
        <h2>Playing the Game</h2><p>Here’s how it goes:</p><ul><li>Groups divide into two or more teams - great for dozens of participants!</li><li>Each team builds a fort out of cardboard boxes.</li><li>Your objective: Destroy the other team’s fort with dodge balls!${list(['Send your opponents to “jail” by hitting them with a dodge ball.', 'Look out, cause if your opponents catch a ball you throw, you’re the one going to jail!', 'Players can be freed from jail when tagged by a teammate.'])}</li><li>The team with the tallest structure at the end of the battle wins!</li></ul><p><strong>Ready to play?!</strong></p>` }) },
];
