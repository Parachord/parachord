# Parachord (unreleased)

**Release date:** not yet released

---

## Home

- **Jump back in shows a playlist you actually played.** When you have no playlist half-finished, its playlist tile now shows the last one you played. Before, it showed whichever of your playlists had changed most recently, so a playlist that updates itself, like a radio station's, appeared there even if you'd never played it.
- **Jump back in picks up albums you started on another device.** If you played part of an album on your phone, or in another app that sends your listens to ListenBrainz or Last.fm, Home now offers it with a resume point, so Play carries on from the next song. Playlists still show only what you played on this computer.
- **Playlists you haven't saved get cover art in Jump back in.** A Weekly Jams, or a service's playlist that came without a cover, now shows a mosaic of its songs' covers instead of a blank tile.
- **Amazon Music no longer shows as connected before you've signed in.** Home's setup used to count it as set up while it was still checking your account, or if that check failed.

## Shuffleupagus

- **"Something like X" gets a real mix.** Ask Shuffleupagus for something like a song and it queues 10 tracks by different artists, with at most one by the artist you named. Before, it often played back the song you named, a remix of it and two of that artist's best-known songs, or listed tracks without queuing them.
- **Shuffleupagus works with GPT-6 Luna and other newer GPT models.** With ChatGPT set to GPT-5.5, the GPT-5.6 family, GPT-6 Sol or GPT-6 Luna, Shuffleupagus failed with an error whenever it tried to play or queue something. It comes with an update to the ChatGPT plug-in, which installs itself. Thanks to @SynVisions.

## Playing music

- **Playback Quality has clearer names.** The top tier is now Ultra (it was HD), and Data saver is now Low, the same as on Parachord for Android. Your setting doesn't change.
- **A music server that stops answering no longer holds up a song.** If your own Subsonic server (such as Navidrome) is down or can't be reached, Parachord now gives up on it after a few seconds and looks to your other sources. Before, a song could sit loading for minutes while it waited.
- **A song that can't start finds another way to play.** If a source fails, or your own music server doesn't answer, Parachord looks once more on your other services and plays from there. If none can play it, it tells you why, instead of asking you to try again.
- **Songs show where they play from sooner.** A song that came from a Spotify or Apple Music playlist shows that service's icon right away, and the other services' icons slide in as they're found. Before, the row could show grey placeholders until the slowest service had answered.
- **Apple Music plays the version from the album you picked.** When a song is on both a studio album and a live one, Parachord now uses the album to choose. Before, it could play the live recording because Apple listed it first. It comes with an update to the Apple Music plug-in, which installs itself.
- **Spotify does the same.** It uses the album to choose between a studio and a live version, where it used to play whichever Spotify listed first. It comes with an update to the Spotify plug-in, which installs itself.
- **YouTube finds more songs.** When someone else's upload came first, Parachord stopped there and found nothing; now it carries on to the artist's own video. Artists with "&" in their name, like Simon & Garfunkel, are found too. It comes with an update to the YouTube plug-in, which installs itself.
- **SoundCloud sticks to the artist's own music.** A song uploaded by a tribute, cover or karaoke account no longer plays as the artist's. It comes with an update to the SoundCloud plug-in, which installs itself.
- **Parachord finds more of your own music files.** A file tagged "Simon & Garfunkel" now matches a song listed as "Simon and Garfunkel", and one tagged with only the main artist matches a song with a guest. If you have both a studio and a live copy, the album decides which one plays.

## Collection

- **Albums and artists you save reach Spotify and Apple Music more reliably.** Saving an album or following an artist often never reached your synced services, because Parachord didn't keep that service's ID for it. Removing a song now also removes it from Spotify when Parachord had added it there. Saves and removals also follow your choice, for each service, of whether to sync songs, albums and artists.
- **What you change while your library syncs is kept.** Saving, hearting or removing something while your library was syncing with Spotify or Apple Music could be undone when the sync finished: a song you hearted disappeared, or one you removed came back. Changes made during a sync now stay.
- **Albums and artists you remove stay removed.** Removing an album or an artist from your Collection could be undone by the next sync when Spotify or Apple Music still had it: Apple Music can't remove albums, and a removal made while sync was paused or offline never reached Spotify. Songs from Apple Music that you removed could come back the same way. They now stay removed until you save them again.
- **A song you saved shows as saved from its other release too.** Save a song from the album and the heart now stays on when the single plays, and the other way round. Parachord checks that it's the same recording first, so a live take or a shorter edit still counts as its own song. If you have both copies saved, clicking the heart removes both.

## Playlists

- **Syncing a playlist adds the right version of each song.** When Parachord sends a playlist to Spotify or Apple Music and has to look a song up there, it now uses the album to choose. Before, a live version could end up in your playlist in place of the studio one. Songs already in your playlists don't change.
- **A service outage no longer marks your synced playlists as deleted.** Parachord now checks that the service is answering before it decides a synced copy is gone. Before, one wrong answer was enough, and that copy stopped getting updates. If a copy marked as deleted is in the service's list again, the mark clears on the next sync that reads your playlists there.

## Backup and restore

- **Back up all of Parachord to one encrypted file.** Settings › Backup saves your Collection, playlists, friends, sync settings, plug-in settings, downloaded plug-ins and sign-ins in one file, locked with a passphrase you choose. Restore it on this computer or another one and Parachord restarts with everything back, though Amazon Music asks you to sign in again. Thanks to @theli-ua.
- **Fix one playlist from a backup.** Restore one playlist puts back just that playlist's songs as your own edit, so the next sync sends them to every service it's synced with. Use it when a sync has damaged a playlist: a full restore would bring the damage back.

## Recommendations

- **Apple Music's picks say which artist they're based on.** Playlists and albums Apple suggests because of an artist you like now sit under "Because you like…" with that artist's name. They used to be mixed in with everything else. It comes with an update to the Apple Music plug-in, which installs itself.
- **"Because you like…" shows a mix of artists.** The row now takes turns between the artists it's based on, and its title names the ones you see first. Before, it could fill up with one artist and name others.

## Your music server

- **Subsonic signs in to servers that can't check its usual sign-in.** OpenCloud Music, and servers with LDAP accounts, refused the Subsonic plug-in because they can't check its hashed password. Turn on "Send the password itself" in the plug-in's settings and it sends the password instead. Use an app token or app password, over HTTPS, because the password can then end up in the server's logs. It comes with an update to the Subsonic plug-in, which installs itself. Thanks to @dschmidt.
- **Plex plays the version from the album you picked.** When your library has a song on both a studio album and a live one, Parachord now uses the album to choose. Before, it played whichever copy Plex listed first. It comes with an update to the Plex plug-in, which installs itself.
- **A Plex server that's off no longer holds up every song.** Parachord waits for it once, then skips it for 45 seconds before trying again. Before, it waited up to 6 seconds on each track, and could remember your songs as not being on Plex. It comes with the same update.

## On Linux

- **Parachord has a system tray icon.** Click it to show or hide the window, or right-click it for the song that's playing, Play or Pause, Next, Previous and Quit. Thanks to @theli-ua.
- **Close the window and keep listening.** Turn on Close to tray in Settings › General and closing the window leaves Parachord playing in the tray. It needs a desktop with a system tray: on GNOME, that's the AppIndicator extension. Without one, closing the window quits as before.
- **Your desktop's media controls can skip around in a song.** Dragging the progress bar in KDE, GNOME, Waybar or another player widget, or using `playerctl position`, now moves the song, and they show where it really is. Before, they always showed the start of the song and couldn't seek. Thanks to @theli-ua.

---

# Parachord v0.9.16

**Release date:** 2026-12-17

---

## Playing music

- **Amazon Music fills in an artist's top tracks.** Play top tracks, Add Top 10 and Spinoff use Last.fm's and ListenBrainz's lists as before. When neither has one, Amazon Music's Popular Songs fill in, and those start playing at once while your other services are checked. Thanks to @theli-ua.
- **A track Amazon Music can't start plays from your next service** instead of stopping with an error.
- **Amazon Music finds more tracks**, such as classical recordings it used to miss, and finds them faster. Thanks to @theli-ua.
- **Apple Music sign-in works again on Windows and Linux.** The sign-in window no longer closes the moment it opens, and Sign out now really signs you out, so you can sign in again or switch accounts.
- **An Apple Music track that can't play in full plays from your next service** instead of playing a 30-second preview.
- **With shuffle on, Play starts on a random track.** Playing a playlist, an album, an artist's top tracks or a friend's top tracks no longer always starts on the first track. Turning shuffle off afterwards puts the rest back in their own order.
- **Subsonic tracks keep playing after your server rescans its library.** A rescan, as Navidrome does, gives every song a new id, and tracks saved before it failed with "an audio format this app cannot decode" every time. Parachord now asks the server for the song's new id and plays it, and remembers it for next time. If the server doesn't have it any more, the track plays from your next service instead. Thanks to @theli-ua.
- **Max is now called HD.** The top Playback Quality tier has a new name, the same as on Parachord for Android. Your setting doesn't change.

## Discovery

- **Jump back in picks up where you left off.** Home's Jump back in now offers a playlist, album or mix you started and didn't finish in the last two weeks, with how far you got, such as "12 of 40 played". Play continues from where you stopped, or with shuffle on, plays the tracks you haven't heard yet. Playlists you haven't saved count too, such as Weekly Jams.
- **Refresh Shuffleupagus's suggestions from the Recommendations page.** A Refresh button at the right of the filter bar asks for a new batch of albums and artists, and tells you if there was nothing new. A refresh that brings no new artists no longer empties the Artists row. Thanks to @theli-ua.

## Smaller fixes

- **The tag editor saves to FLAC, M4A, Ogg and WAV files too**, not only MP3. Before, an edit to any other file changed only what Parachord showed, not the file. Thanks to @Borewit.
- **The update download's progress no longer flickers.**
- **Home no longer flashes "Finish setting up · 0 of 1"** at launch while the browser extension reconnects.
- **Shuffleupagus keeps working after it fills your queue.** When it added songs to the queue in more than one go, your next message in that conversation failed with an error.

---

# Parachord v0.9.15

**Release date:** 2026-12-02

> Your Plex or Subsonic server's library and playlists come into Parachord. Your loves reach Apple Music, Amazon Music, Plex and Subsonic. A synced playlist shows where it syncs, and duplicate playlists can be merged and stop being made. Scrobbles carry the exact recording and are kept when they can't be sent. Compilations play, each track under its own artist.

The plug-in features below come with plug-in updates, which install themselves, and need this version of Parachord.

---

## Your music server

- **Your Plex or Subsonic library shows in your Collection.** Its songs, albums and artists sit alongside what you saved and your local files, and play from your server.
  - Showing isn't saving: nothing from the server is hearted, followed or sent anywhere until you do it. It shows even while the server is off, and hides while the plug-in is signed out or its "Show my library in the Collection" switch is off. Navidrome, gonic, Airsonic and Jellyfin (with Subfin) work through the Subsonic plug-in (#1515).
- **Import your server's playlists.** The plug-in's settings list them, with Import beside each. Keep one updated (checked every hour) or save it as it is; if it's deleted on the server, your copy keeps its tracks (#1515).
- **Plex signs in like your other services:** one account row, Sign in opens Plex in your browser, and every music library is used until you choose which. It's also what gets Plex ready for the phone apps.

## Loves

- **Your loves reach more of your services.** A song you love can be favorited in Apple Music, liked on Amazon Music and Plex, and starred on Subsonic or Navidrome.
  - Each service has its own switch in its plug-in's settings, and Send catches up what you loved before. Import brings your Amazon likes, Plex 5-star tracks and Subsonic stars into your Collection (Apple doesn't let apps read favorites). Parachord never removes a love anywhere. On Amazon without Music Unlimited, only tracks you've bought play from Amazon. Thanks to @theli-ua (Amazon) and kiarie00 (Subsonic, #1658).
- **Loves are part of sync.** Pausing a service in the Collection's Sync menu pauses its loves too, and Send offers what it missed when you turn it back on. Last.fm and Subsonic get their own row there, and ListenBrainz gets a Loved tracks switch.

## Playlists and sync

- **See where a playlist syncs.** A synced playlist's page shows where it comes from, each service it's copied to, and when it last synced or what's wrong. Click a service to stop syncing to it, keeping or deleting the copy there.
- **Merge duplicate playlists.** A playlist that came in twice, once from each service, says so on its page, and the Playlists page counts them with Review. Merge keeps the original and removes the extra copy here, never on your services, and lists any songs only in the copy so you can add them (#1716).
- **No more new duplicates.** Changes always go back to the playlist they came from, never another one with the same name, and an Apple Music copy gets only the songs it's missing instead of the whole list again (#1705). Copies Parachord makes on Spotify and ListenBrainz now say "Synced by Parachord from" their service, so Parachord on another computer links them instead of importing them twice (#1707). Remove the duplicate songs already in Apple Music copies in the Music app; Apple doesn't let apps remove tracks.
- **Keep local only sticks.** Syncing between services no longer copies a playlist you chose to keep local.
- **A deleted playlist stays deleted.** Delete with Stop syncing keeps its copies on your services and no longer imports any of them back, even after you change your sync settings.
- **Tracks keep their matches.** A service that was slow or down no longer wipes a match when a playlist is re-checked, rows wait for your plug-ins after a restart instead of coming up empty, and grey placeholders show which services are still being asked.
- **Your sync switches are respected.** With Liked Songs, Albums or Artists off for a service, what you save no longer goes there.

## Albums

- **Compilations play.** Tracks on a Various Artists album, a soundtrack or a DJ mix play under their own artists, and the tracklist has an artist column. "Various Artists" no longer has an artist page of its own.
- **The album you clicked, with its own cover.** An album by two artists, or one MusicBrainz doesn't have, opens the right album; a live album lists its other editions; a brand-new album opens the edition that has tracks. A cover from your services must be that album's, and old mismatched ones are replaced as you see them. Thanks to @theli-ua.

## Discovery

- **Save a recommended playlist without opening it.** Right-click it on Recommendations and choose Save to Playlists. It stays updated, and becomes a snapshot if the service deletes it. Thanks to @theli-ua for the idea (#1659).
- **A recommended playlist reopens where you left it** after a restart, and "Playing from" opens it instead of closing the queue (#1653).
- **Turning off a plug-in's recommendations** also removes its similar listeners and its filter.

## Playing music

- **The right version plays.** When a service has a song more than once, Parachord picks the copy from the album you're playing, so a studio track doesn't play as the live one, and a duet plays the duet, not a solo version. Subsonic and Amazon Music now leave that choice to Parachord. Thanks to @theli-ua (#1258).
- **Apple Music moves on to the next track on Windows and Linux** (and on a Mac before its own player is ready). Thanks to @amarruedo, who found the cause (#1672).
- **Dolby Atmos plays on more Amazon tracks.** With Spatial audio on, tracks that played in HD stereo now play in Atmos: Parachord reads both ways Amazon labels its Atmos streams, and asks for the exact version of the track rather than a substitute that may be stereo only. Thanks to @theli-ua (#1741, #1744).
- **A signed-out Amazon no longer interrupts what you're playing.** The song plays from another source with a toast offering Sign in; you're asked only when Amazon is its only source. Every plug-in with a sign-in window now asks the same, clearer way.

## Scrobbling

- **Plays reach ListenBrainz and Last.fm as the exact recording**, so they're no longer filed under another version. Thanks to @theli-ua.
- **Scrobbles aren't lost.** A failed one is sent when that service next takes one. When a service signs you out, Parachord tells you and keeps your plays for up to 14 days.

## Smaller fixes

- **Playlist covers keep up with their tracks**, so a daily playlist like Daily Brew no longer shows yesterday's covers.
- **Deleting the playlist you're looking at goes back to Playlists.**
- **Back from an album takes one step** from Home, Fresh Drops or Charts (#1651).
- **A plug-in's Update button installs the update**, and when an update needs a newer Parachord it says so instead of offering a button that can't work.
- **Removing a plug-in clears only its own recommendations.**
- **Ticket sellers are named in full:** SeatGeek and Ticketmaster, not "SG" and "TM".
- **The queue's loading placeholders are dark**, to match its panel, and **long artist names end in "…"** in the playbar.

---

# Parachord v0.9.14

**Release date:** 2026-11-23

> Amazon plays the songs you've bought on any account, Bandcamp only offers tracks you can play, Subsonic can report your plays to your server, and related artists, top tracks, discographies, charts, your listening history and artist bios come from every plug-in that has them. Saving a playlist no longer freezes the app, a synced playlist can be refreshed on the spot, and a plug-in that needs you to sign in no longer looks turned on until you have.

---

## Services

- **Bandcamp: only tracks you can play.** Some artists make their Bandcamp tracks buy-only, and Bandcamp's search doesn't say which. Parachord used to offer those as Bandcamp sources, then fail to play them. It now checks: a buy-only track never plays from Bandcamp, and Parachord doesn't swap in someone else's upload of the same song. Buy on Bandcamp still shows for it. This comes with the Bandcamp plug-in update, which installs itself.
- **Amazon: play the songs you've bought, without Music Unlimited.** With Amazon Prime or a free Amazon Music account, Parachord used to play nothing from Amazon. It now plays the songs you've bought from Amazon, which are yours on any plan: they show the Amazon icon and play like any other source. Everything else from Amazon still needs Music Unlimited, and plays from your other services instead. The Amazon Music plug-in's settings say so. Parachord reads your purchases from your Amazon library, so a new purchase shows up within a few hours or after a restart. This comes with the Amazon Music plug-in update, which installs itself, and needs this version of Parachord.
- **Subsonic: report plays to your server.** A new switch in the Subsonic plug-in's settings, "Report plays to your server" (under your server and account), sends what you play from your server back to it: it shows as Now Playing there while it plays, and counts as a play once you've listened past the usual scrobble point. Only tracks that play from your server are reported. It's off by default, since a server that also scrobbles to Last.fm or ListenBrainz could count the same play twice. It needs this version of Parachord and the Subsonic plug-in update, which installs itself. Thanks to kiarie00 for the idea (#1546).
- **Amazon: songs you've bought start more reliably.** The first one you play after signing in starts as it should, and one that won't start the usual way plays another way instead of being skipped. This comes with the Amazon Music plug-in update, which installs itself.
- **Apple Music: no more broken playback or Apple error dialogs on a quick double play.** When Apple Music plays through its web player and you start two songs in quick succession, they no longer trip over each other. If your Mac's own Apple Music player isn't ready (it can happen after a macOS update), Parachord says so and suggests opening the Music app once, which fixes it.

## Discovery

- **Related artists and Spinoff ask every plug-in that can answer.** An artist's Related Artists tab and Spinoff now ask each plug-in that knows similar artists or tracks (Last.fm and ListenBrainz today), and still show what the others found when one of them is down. ListenBrainz's closest match is no longer left out, and its matches now rank fairly against Last.fm's. This comes with the Last.fm and ListenBrainz plug-in updates, which install themselves, and needs this version of Parachord.
- **An artist's top tracks from more than Last.fm.** Playing an artist, Add Top 10 to Queue, Spinoff and an artist radio now ask every plug-in that knows an artist's most played songs: Last.fm, and ListenBrainz when you're signed in to it. If none of them can answer, Parachord says it couldn't load the tracks instead of saying the artist has none. This also comes with the plug-in updates and needs this version of Parachord.
- **Artist pages when MusicBrainz can't help.** When MusicBrainz is slow or doesn't know an artist, the artist page fills in their albums from your plug-ins: Spotify, Apple Music, Last.fm or Discogs, in your source order. A plug-in whose "Use metadata from" switch is off isn't asked. This comes with updates to those four plug-ins and needs this version of Parachord.
- **Pop of the Tops: pick the chart.** Both tabs now have a Source and a Region menu. Albums and tracks come from Apple Music (by country), Last.fm (tracks, worldwide or by country) and, new, ListenBrainz (what everyone on ListenBrainz played this week). The Albums tab can show other countries than the US now too. Apple Music's charts show whether or not you've turned the plug-in on, as before. When the first source in your order can't load its chart, the next one's shows. This comes with the Apple Music, Last.fm and ListenBrainz plug-in updates and needs this version of Parachord.
- **History works with ListenBrainz alone.** Top Tracks, Top Albums and Top Artists used to need a Last.fm account; they now come from whichever service you're signed in to, Last.fm or ListenBrainz, with a Source menu to switch when you use both. Recently Played still combines both. This comes with the Last.fm and ListenBrainz plug-in updates and needs this version of Parachord.
- **Artist bios: pick the source.** An artist's Biography tab now has a Source picker listing every plug-in with a bio for that artist (Wikipedia, Discogs and, new, Last.fm), so you can read another one's. Parachord remembers your pick and shows that source first for every artist that has a bio from it; until you pick, Wikipedia's comes first, as before. Last.fm's bios never showed before. The playbar's artist tooltip and Search's artist preview use the same bios. This comes with the Wikipedia, Discogs and Last.fm plug-in updates and needs this version of Parachord.
- **Add a friend by name, where you are.** Typing a username in Add a friend now looks first on the services you're signed in to, so someone who uses only ListenBrainz no longer gets a Last.fm stranger with the same name. Profile links work as before. This comes with the Last.fm and ListenBrainz plug-in updates and needs this version of Parachord.

## Playing music

- **Play from shows your pick right away.** Choosing a source in the playbar's Play from menu now shows it while that source starts, instead of the old one until the music changes. If the source you picked can't play the song, what was playing carries on, and Parachord tells you, instead of stopping.
- **A song you have only as a file finds its other sources.** Once it starts playing, Parachord looks it up on your services once, so its other sources show and it plays from them when the file isn't there.

## Playlists and sync

- **Refresh a synced playlist now.** A playlist that comes from a service, such as a Daily Brew rebuilt every morning or a playlist you follow, has a Refresh button at the top, so you don't wait for the next sync. It says whether anything changed, and when the service sends nothing back, it says so and leaves your playlist as it was.
- **A synced playlist shows its latest tracks.** After a sync brought in a playlist's new tracks, opening it could still show an older list, and Export saved that older list. Both now show what the playlist really holds. Editing such a playlist no longer puts the older list back, on Parachord or on your services.
- **Daily playlists update with the next sync.** Every sync now checks every playlist you sync for changes, so one that's rebuilt daily is picked up within one sync, even with a long list of playlists. A rebuilt playlist also keeps its created date.
- **Playlists from a link keep your edits across restarts.** Every start of Parachord rebuilt each playlist you'd imported from a link (a hosted XSPF) from the link itself, which undid any edits you'd made to it here and moved it to the top of Recently modified. It's now updated in place, and only when the link's tracklist changes.
- **Recently modified means the tracks changed.** The Playlists page's and the Add to playlist panel's Recently modified, and Home's "Your playlists, freshest first", now go by when a playlist's tracks last changed. Parachord finding sources for a playlist's songs no longer counts, so playlists you haven't touched stop jumping to the top, and Home says "Refreshed" only when a playlist's tracks really changed.
- **A playlist from a link isn't "changed by you" when the link changes.** An update to a hosted playlist no longer asks whether to keep your changes when you made none.
- **Sync no longer removes tracks it couldn't look up.** Sending a playlist to another service first looks each song up there. When a lookup failed, because the service was rate-limiting Parachord, the network dropped or ListenBrainz's lookup service was down, Parachord treated the song as missing on that service and left it out, and the playlist there lost it. Now it waits and tries again on the next sync. Only a song the service really doesn't have is left out.
- **Remove a playlist's duplicate tracks in one go.** When a playlist holds the same song more than once, its page says how many duplicates there are and offers Remove duplicates. The first copy of each song stays where it is, and your other services get the cleaned list on the next sync. A live version, a remix or a different recording of the same name doesn't count as a duplicate.
- **Saved weekly playlists get their own names.** Saving a Weekly Jams or Weekly Exploration now names it by its kind and week, such as "Weekly Exploration · Nov 17, 2026", so two weeks never share a name, and one can't overwrite another on your services.
- **A synced playlist shows everywhere it syncs to.** A playlist that comes from one service and that Parachord also keeps on others, such as a Spotify playlist mirrored to Apple Music and ListenBrainz, now shows a badge for each of those services on its page, in each service's colour. It used to show only where it came from.
- **Playlist covers look right.** A cover with see-through corners no longer shows the album mosaic behind it. Mosaics use a song's own cover even when it has no album name, and look up at most 12 albums per playlist.

## Speed

- **Saving a playlist no longer freezes the app.** Parachord kept every playlist in one large file and rewrote all of it for every change, which could freeze the app for up to a second at a time while songs were finding their sources or a sync ran. Each playlist now has a file of its own, so a save takes a few milliseconds, and a sync reads only the playlists it changes. The first start of this version moves your playlists over, in about a second; your old playlist file is kept as a backup. An older version of Parachord started after this one won't see your playlists.

## Settings and plug-ins

- **A plug-in that needs a sign-in doesn't look turned on until you sign in.** Its switches and its tile on the Plug-Ins page read as off, and its settings put your account first. Your choices are kept and come back when you sign in.
- **Import your Last.fm loves again.** The loved-tracks import had gone missing from Last.fm's settings unless you were signed in to scrobble to Last.fm. Importing needs only your username, so it's back in Last.fm's and ListenBrainz's settings whether you scrobble there or not. Both now show loved tracks the same way: Import loved tracks, a Push loves switch (which does need the scrobbling sign-in), and Send for the loves you saved before turning that on.
- **Each music plug-in's settings say how its playback quality is set.** In Parachord's Playback Quality setting, or, for Spotify and for Apple Music through the Music app, in that app's own settings.

## Smaller fixes

- In History, an album's name opens the album, as the artist's name opens the artist. Thanks to @theli-ua.
- A sidebar item's "+1" badge no longer nudges its row and everything below it down for a moment.
- Home's concert cards open the artist's On Tour tab, as the Concerts page does, and concerts near you no longer match a state's letters inside another city's name.
- A history mix's "Playing from" opens the mix, not Home.
- Asking Shuffleupagus for a mix without saying how many songs gives you 10.
- In the chat, two cards on one line show as two cards, and a reply's links open only web pages or Parachord's own commands.
- Counts read "1 play" and "1 track", never "1 plays" or "track(s)", and something from 360 days ago reads "12mo ago", not "0y ago".
- An artist photo that failed to load is looked up again later, instead of being saved as "no photo".
- Gemini: Parachord sends your API key in a request header, as Google recommends.

## For plug-in authors

- **`this.host`.** A plug-in reaches Parachord through `this.host`: its version, its platform, the plug-in's own settings, opening a link, and the host bridges its manifest asks for in `requires.hostBridges` or `optionalHostBridges`. The full contract is "The plug-in host contract" in the plug-ins guide.

---

# Parachord v0.9.13

**Release date:** 2026-11-18

> A new Home gets you playing in one click and walks a new install through setup, and the whole app now shares one look that works in both themes and from the keyboard. Plug-ins do more: your services' plug-ins now feed Recommendations, Home's mixes and the people you might like to follow, Amazon Music lives entirely in its plug-in so its fixes arrive as plug-in updates, and a new Plex plug-in plays from your own server. The music files on your computer join your Collection, and every plug-in's settings now look and work the same way.

---

## Home

- **A new Home, built to get you playing in one click.** It opens with Jump back in, then your services' mixes, your playlists, albums you might love, Fresh Drops, concerts near you and a box for asking Shuffleupagus anything.
- **Jump back in.** Your freshest playlist, your Recent Loves, the album behind your latest love and a mix made from your listening, one click each.
- **Made from your listening.** Your services' play-history mixes, such as Apple Music's Heavy Rotation and ListenBrainz's Daily and Weekly Jams, share one row led by your Recent Loves, with a filter by service. This needs the latest Apple Music and ListenBrainz plug-ins, which update themselves.
- **Your playlists, freshest first.** Playlists are ordered by when their tracks last changed, so one that refreshes itself stays up front, and a badge such as "Δ 12" shows how many tracks a change brought in.
- **A new first run.** On a new install, Home walks you through three steps: connect your services (Plex included), bring in your music, and start listening. Skip it any time; Home's button brings it back, and also opens the release notes for your version. A new welcome tour explains what Parachord does (find it again in Settings › About). If you already use Parachord, nothing changes.
- **Fresh Drops no longer disappears from Home at launch.** A refresh that ran before your collection loaded could empty the list. It now waits, and keeps what it has if it finds no artists.
- **Smaller changes.** Pop of the Tops stands in until Fresh Drops has releases from artists you follow. Announcements show on Home only. Continue Listening, Recently Added, Friend Activity and the collection stats are gone.

## Your Collection

- **Your music files are part of your Collection.** Albums and artists from your music folders now show alongside the ones you've saved, and something you have both as a file and from a service shows once, with every place it plays from.
- **Showing up isn't saving.** Nothing that's there only because of your files is followed or loved, or sent to your services, until you save it yourself. Removing a local album hides it and leaves your files alone.
- **No more doubles.** Two saved copies of one album, such as "X" and "X - EP", show as one. A hearted song no longer shows up twice after a Spotify or Apple Music sync, and earlier doubles merge into the copy you saved, without unliking anything.
- **Pick which edition of an album to show.** The card under an album's cover shows where its track list came from; click it to switch to another edition, such as the deluxe version or the one Apple Music or Bandcamp carries. Thanks to @theli-ua.
- **Albums open complete, and stay put.** Parachord now prefers an album's digital edition, so George Michael's "The Faith Tour" opens with all 18 tracks instead of 9. The first track list to arrive now stays put.
- **Local files are easier to find.** Searching for "光" or "Кино" finds them instead of unrelated tracks, and "Bjork" finds "Björk"; your library updates itself the first time you start this version.
- **Smaller fixes.** Release dates no longer show the day before if you're west of UTC. A track opened from a link no longer gets "Single" or its service's name as its album. People you follow on Last.fm or ListenBrainz show up in Friends without a restart.

## Playing music

- **Your queue picks up where you left off.** After a restart, Play resumes the song you were on from where you stopped, instead of from 0:00.
- **Repeat works, and shuffle shuffles.** The repeat button repeats the queue or the current song, and Parachord remembers your choice. Shuffle from the menu, a link or the AI DJ now shuffles the queue, as the playbar button does.
- **Previous works as it does on Android and iOS.** More than 3 seconds into a song, it starts the song over. It also goes back to the song you were on before you played something from a list, a link or the AI DJ.
- **Play starts on the first click.** Play on a paused or restored song could take a few clicks; now one does it, and after a track fails, Play tries it again.
- **Offline, the queue stops instead of emptying itself.** Parachord used to skip track after track until the queue ran out. It now stops on the first and says to check your connection; local files still play.
- **Media keys keep the play button in step.** On a Mac, Apple Music's web player could take over the media keys and Control Center. They now always go to Parachord, and the button follows the music however it was resumed.
- **Songs find their sources faster, and keep them.** A service now gets 8 seconds per track, and one that's slow or busy is asked again later instead of being saved as "not found" for a week. When a plug-in update finds tracks it used to miss, it's asked again the next time they come up.
- **More songs find the right match.** "Erykah Badu and The Alchemist", "&", commas and "feat." now count as the same credit, so tracks with several artists stop losing sources. Spotify prefers the studio recording over a live one, and SoundCloud and Bandcamp pick the song, not a demo, medley or remix.
- **Songs show only the services that can play them.** The queue and Search now show the same icons as a playlist row, in your priority order. A song nothing can play is greyed out in every list, unless you have it as a local file.
- **Song lengths are real.** Playlists from links that list no lengths now show each song's length from its best source, not 0:00, and Bandcamp's and YouTube's made-up lengths are gone. This needs the latest Bandcamp and YouTube plug-ins, which update themselves.
- **Smaller fixes.** Listen Along no longer stalls when your friend changes songs. Spinoff works for very popular songs, such as "Shape of You", that Last.fm has few similar tracks for.

## Services

- **Plex: play from your own Plex server.** A new Plex plug-in signs in with your Plex account and plays your Plex music libraries inside Parachord, in search and as a source on songs you already have. Thanks to @jphastings, who wrote it.
- **Plex: good to know.** Your Plex library doesn't fill your Collection yet; that's planned.
- **Amazon Music: fixes arrive as plug-in updates.** Amazon's support now lives entirely in its plug-in, so fixes reach you without waiting for a new Parachord release. Thanks to @theli-ua, who did the whole move.
- **Amazon Music: better quality, smoother starts.** With Adaptive on, the Max tier now reaches lossless FLAC, and a quality Amazon won't play falls back to the next best one mid-track instead of skipping through your queue. Tracks no longer stutter as they begin (thanks to @theli-ua).
- **Amazon Music: prefer Dolby Atmos mixes.** A new option under Playback Quality plays the 5.1 core of a track's Atmos mix, mixed down on stereo output. It replaces FLAC at the Max tier, so it's off by default. Thanks to @theli-ua.
- **Amazon Music: more tracks and playlists, and sign-in works.** Search finds songs that were buried under an artist with the same name as the title (thanks to @theli-ua). Community playlists now open with all their tracks, and on a new install the sign-in window no longer closes itself before you've signed in.
- **Bandcamp: tracks play inside Parachord.** Instead of a small floating window, they play in the app with seek, volume, the real track length and the queue moving on. Buy is still there.
- **Apple Music: works again after you sign in.** Parachord now checks your sign-in with Apple at startup and asks you to reconnect when it no longer works, instead of failing quietly while Settings said connected. Allowing access in System Settings takes effect without a restart.
- **Apple Music: steps aside until it's connected.** Signed out, Apple Music can only play previews, so it's now greyed out and skipped for playback until you connect; Amazon Music on Prime is treated the same way. When Apple is busy, tracks are no longer marked as not found.
- **Spotify: seek, Android, a clean quit and backing off.** Seeking now works on Spotify tracks, Spotify plays on Android phones again, and quitting Parachord pauses Spotify. When Spotify asks Parachord to slow down, Parachord waits, even across a restart, and the Sync menu shows when Spotify will be back.
- **SoundCloud and Subsonic: more tracks, fewer false misses.** SoundCloud tracks served only in encrypted form now play. A failed SoundCloud or Subsonic search (offline, or the server down) is asked again later instead of counting as "not found". On Navidrome, Japanese, Chinese and Korean titles punctuated differently now match, and hovering the title shows the real bitrate on Subsonic and Bandcamp. Thanks to @theli-ua for the Subsonic changes.

## Discover

- **Recommendations, grouped into sections.** The page now has Songs, Albums, Artists, Playlists and Listeners, each mixing the picks from every service you use, Shuffleupagus included. Thanks to @theli-ua.
- **Grouped by why they were picked.** Playlists and Albums split into groups such as Made for you, Because you like and From the editors, and a filter bar shows one service's picks across the page. This needs the latest Amazon Music, ListenBrainz and Apple Music plug-ins, which update themselves.
- **Apple Music and Amazon Music picks.** Signed in, you get each service's mixes, albums and playlists for you, and Amazon's editorial shelves. An album that isn't out yet is marked "Coming" with its release date. Thanks to @theli-ua for the Amazon Music picks.
- **Find listeners who share your taste.** A new Listeners section suggests people whose recent listening is close to yours, from ListenBrainz and your Last.fm friends' friends. Follow adds them to your friends.
- **Recommendations open at once, with new music.** The page shows last time's sections straight away and each service's picks as they arrive. ListenBrainz's pick is now Weekly Exploration, its new-music playlist, rather than Daily Jams.
- **Fresh Drops shows the last three months, and its filters work.** Older releases drop off by themselves, a collaboration shows once, and Albums, EPs and Singles keep working however often you switch. The same fix stops repeated cards in Concerts, Search, History and your Collection.
- **Concerts list a shared show once.** A show with two of your artists is one card under the headliner. Listings refresh themselves daily and when you change your location, so the Refresh button is gone.
- **Artist pages hold up.** When MusicBrainz is down, an artist page shows albums from your other services or says it couldn't load them, instead of "No albums found". Going back from an album shows the right artist, and filters stay where you put them.

## Playlists and sync

- **Synced playlists update on their own.** A playlist you imported from Spotify, Apple Music or ListenBrainz now takes the latest version on the next sync, and if you've edited it, you choose which version to keep.
- **Turn a service's sync on or off from the Sync menu.** Off pauses it and keeps everything it synced; on picks up where it left off.
- **Import your Last.fm and ListenBrainz loved tracks.** A new button in each one's settings adds your loves to your Collection, with the date you loved each one. Tracks you removed stay out. Thanks to @theli-ua.
- **Playlists keep their own cover.** Synced Spotify and Apple Music playlists show the cover they have there. A recommended playlist, or one imported from a link, keeps its cover instead of tiling it four times (thanks to @theli-ua). A hosted or imported XSPF playlist shows the cover its file names, and exported playlists now include their cover.
- **Choose how a playlist link updates.** Importing from a link asks whether to keep it updated or save it as it is today; one Auto-update button in its header switches it later.
- **More playlist links work.** ListenBrainz playlist links now open, play and import like Spotify ones, and YouTube playlist links import again. This needs the latest YouTube plug-in, which updates itself.
- **Sync links and edits stick.** Saving a playlist no longer drops its link to another service, and a playlist imported while sync setup finishes stays in your list (thanks to @theli-ua for finding and fixing it). Edits to a hosted playlist reach its synced services and no longer vanish on restart.
- **ListenBrainz and Apple Music sync, clearer.** A playlist deleted on ListenBrainz is noticed on the next sync, and you choose what to do; Copy Link on a private one asks before making it public. Apple Music sync setup shows what went wrong instead of "Unknown error".

## Links and the AI DJ

- **A link or AI request no longer plays the wrong song.** `parachord://play` links, chat links and the AI DJ now say they couldn't find a song instead of playing something else.
- **A link that opens Parachord plays.** A `parachord://play` link that starts the app now waits for your services, then plays, instead of saying "Could not find". Plug-ins such as Subsonic no longer look signed out for that first search. Thanks to @theli-ua for finding it.
- **Songs you have only as files.** Links, the AI DJ and an artist-and-title search now find them.
- **Failed links leave your music alone.** Radio, Listen Along, album and playlist links no longer clear your queue or blank the playbar when nothing plays.
- **The AI DJ queues and resumes properly.** Queueing starts playing even if the first track can't be found, and Resume carries on with the paused track instead of skipping.
- **Achordion links play.** Drag a song, album or playlist link from Achordion onto the player or the queue to play it from your services, and ListenBrainz playlists and users, a friend's track and an album's Share menu link to their Achordion page. This needs the latest Achordion plug-in, which updates itself.
- **Links can't lead Parachord onto your home network.** Parachord now refuses a redirect to an address on your local network, such as your router.

## Settings and plug-ins

- **Every plug-in's settings look and work the same way.** One switch turns a plug-in on, every service signs in and out from the same account row, and Advanced opens the same way everywhere.
- **Choose what each service is used for.** Under a plug-in's switch you can turn off Play from it, Use metadata from it and Use recommendations from it, and keep the rest. A plan that can't play, such as Amazon on Prime, shows Play from off and says why.
- **Plain words.** Each plug-in says what it does and what it needs before you turn it on. Settings show what's really on: a paused sync, a plug-in that needs attention, or scrobbling that's off while you're still signed in.
- **Last.fm keeps working if your own key is turned down.** Last.fm API keys need a Last.fm Pro account from 1 December. If you added your own key in the Last.fm plug-in and Last.fm refuses it, Parachord switches to its own key, tells you once, and keeps your scrobbles until they can be sent. Saving your keys again tries them again, and pressing Save no longer clears a key you didn't retype.
- **Smaller fixes.** Light, Dark and System are three tiles again. Clear cache asks first. The Ticketmaster key link opens the right site.

## Look and feel

- **One look across the app.** Buttons, dialogs, menus, cards, filters and page headers now come from one shared set, with one palette in both themes, which fixes dark-mode spots with light colours or unreadable text.
- **Everything works from the keyboard.** Every card and row can be reached with Tab and opened with Enter, you can reorder without dragging, and "?" shows every shortcut. Parachord honours your system's reduced-motion setting.
- **Icons are icons.** Many icons showed as text characters (▶ ✕ ♫) because the icon set never loaded. They're real icons now.
- **Small windows work.** At the smallest window size, grids, rows, page headers and the queue all fit, with nothing cut off.
- **Words used the same way.** What you install is a plug-in, Spotify and the others are services, and where a track plays from is its source. An error says what happened and what to do.
- **Fewer interruptions.** "Added to queue" and similar pop-ups are gone; the queue and sidebar badges already show it.

## For plug-in authors

- **Plug-ins can feed more of the app.** A plug-in can now supply Recommendations (`recommendations`, now open to service plug-ins such as Apple Music and Amazon Music), Home's "Made from your listening" mixes (`historyMixes`) and the Listeners section (`similarUsers`).
- **Plug-ins describe themselves to the app.** New capabilities and manifest fields let a plug-in report its sign-in and plan state (`status`), name the link types it opens (`urlTypes`), declare the host bridges it needs (`requires.hostBridges`), sync a library (`librarySync`), play files from the local library (`local`), follow the system volume (`systemVolume`), word its own errors (`describeError`) and build a source straight from a track's link (`sourceFromUrl`). See the plug-in docs.
- **Settings drawn from shared parts.** A plug-in's settings are laid out from its manifest (account, keys, Advanced, help links), and a plug-in that draws its own panel (`renderSettings`, as Plex does) builds it only from the shared components the app hands it in `ctx.components`.
- **A shared library for a plug-in's helpers.** Helpers that several functions use can live in one `_lib` entry, reached as `this.lib`, and the build catches a function that uses a name it doesn't define. A plug-in that uses it needs this release or later. Thanks to @theli-ua.

---

# Parachord v0.9.12

**Release date:** 2026-11-03

> Search and artist pages show results in about a second instead of five to twenty, and a track you click plays without waiting behind everything else loading. Amazon Music now plays in Parachord's own player, with a quality setting, for Music Unlimited accounts. SoundCloud tracks play in the app instead of opening your browser. And covers stop flickering, going missing, or pointing at images that don't exist.

---

## Faster search

- **Results in under a second.** Search used to wait on three MusicBrainz lookups, one after another at one per second, and showed nothing until the last answered: five seconds and often far more. It now asks the music services you've turned on at the same time, shows their results as soon as they arrive (usually well under a second), and adds MusicBrainz's below them as they come in, without moving what's already on screen. Where a service and MusicBrainz find the same song, it's one row that plays from either.
- **Typing doesn't pile up lookups.** Pausing mid-word started a search for the half-typed word, and its lookups stayed in the queue ahead of the search you meant. They're dropped now.
- **Better top results.** Search used to rank songs by how well the title alone matched what you typed, so "portishead roads" favored covers titled "Portishead - Roads" over Portishead's "Roads". It now matches the artist and the title together, prefers the services you rank higher, and favors songs several services agree on.
- **Originals before covers.** Searching an artist's name listed albums with the name in their title, mostly covers ("Into Dust (Mazzy Star Cover)"), ahead of the artist's own; searching a song title could list several covers before the original. Search now counts it when your query names an artist or matches a title exactly, and uses how much each artist and album is listened to on ListenBrainz (and Spotify's popularity, if you use Spotify), so Mazzy Star's albums lead a search for "Mazzy Star" and the original "Fade Into You" leads that one. When the original arrives a moment after the covers, it moves up once.

## Faster artist and album pages

- **Artist discographies show as they load.** An artist page waited for albums, EPs and singles before showing any of them. Albums now appear as soon as they arrive, and opening an artist from Search skips a lookup it no longer needs.
- **Covers no longer hold up what you clicked.** Cover lookups, artist bios and Home's suggestions used to queue ahead of the page you opened; at launch, five cover lookups could make an artist page wait 15 seconds. They now wait behind anything you asked for, and a slow lookup already running no longer blocks your click.
- **Playing a track goes first.** Clicking a track that hasn't been matched to a service yet now finds it ahead of everything else the page is loading, instead of waiting behind every other track on the page (up to 9 seconds on an album). On album pages, clicking such a track used to open a search instead of playing it; it plays now.
- **Album pages show their tracks sooner.** Opening an album from an artist page took three MusicBrainz lookups, a second or more apart, before the track list appeared; it now takes one. Your services are asked for the track list at the same time, and theirs shows if it arrives first (usually under a second), where the page used to wait five seconds before asking them. The track count shows a loading bar instead of "Loading...".
- **Reopening on an artist page uses what's saved.** If the app reopened on an artist page, it looked the discography up again from MusicBrainz and filled it in one release type at a time, every launch. It now waits the second or so for the saved data and shows everything at once.
- **First visits to an artist don't sit empty.** If MusicBrainz hasn't answered after three seconds, the page shows the artist's releases from Spotify, Apple Music, Last.fm or Discogs until it does.
- **Play, Add to Queue and Add to Playlist on album cards start sooner.** On Search, Home, Fresh Drops, Charts, the Top Albums lists and from AI chat, these waited on MusicBrainz for the track list, and did nothing if it failed. Your services are now asked at the same time and whichever answers first is used; album cards from a service in Search, which used to fail, work now.
- **Works when MusicBrainz's IPv6 address doesn't.** On November 1, MusicBrainz and the Cover Art Archive accepted connections over IPv6 and then dropped them, for hours, while IPv4 worked, so every lookup failed. Parachord now retries over IPv4 when that happens.

## Album art

- **Bandcamp covers.** Covers from Bandcamp search never loaded: Bandcamp's search returns an image address that doesn't exist. Parachord now builds the right one.
- **A search cover that fails to load is replaced** with one from another source, instead of leaving a blank square.
- **Faster covers when a source is slow.** Search shows the cover a service already returned if the usual lookup takes more than two seconds, and songs without an album name get covers too.
- **ListenBrainz covers** for friends' listens and top albums, your own ListenBrainz history, and the weekly playlists now come from ListenBrainz itself instead of a MusicBrainz search per item.

## Amazon Music

- **Amazon plays in Parachord's own player.** Amazon Music used to play inside a hidden Amazon web page that Parachord steered from outside, so skipping, seeking, the progress bar and your keyboard's media keys didn't always agree with what you heard. Its stream now plays in Parachord's player like other services. Thanks to @theli-ua, who built it.
- **Choose Amazon's stream quality.** **Settings → General → Playback Quality** picks Max, High, Standard or Data saver, and can adjust to your connection. With an HD plan, Max plays lossless; other plans get the best quality they include, and a change applies to the song already playing. This replaces the quality choice in Amazon's own settings, and what you picked there doesn't carry over: everyone starts on Max, adjusting to your connection.
- **Two-factor sign-in works.** The sign-in window closed while Amazon was asking for your code, reported success, and then asked you to sign in again, over and over. It now waits for the whole sign-in, and Amazon shows "Setup required" in Settings when you're signed out.
- **No more surprise sign-in prompts.** Amazon refreshes part of its session every so often, and a page load caught in that moment made Parachord ask you to sign in while you were signed in. It now retries quietly first.
- **Playing Amazon tracks needs Music Unlimited.** On Amazon Prime, playing a track could start a station of similar music instead of the song you picked. Parachord now checks your plan: with Music Unlimited, Amazon plays as before. With Prime, or when Parachord can't confirm your plan, Amazon stays on for album art, artist photos, links and playlist import, but its tracks aren't offered for playback. Songs play from your other services, Amazon icons don't show on tracks, and Amazon's tile in Settings says "Prime: no playback" (or "Plan not confirmed"), with the reason when you hover.
- **Upgrading turns playback back on.** After you move to Music Unlimited, open Settings: Amazon returns to its place in your priority order, and Parachord looks for Amazon matches again for tracks it skipped.
- **No sign-in pop-up from background searches.** "Play Amazon Music in Parachord?" used to pop up while pages were finding tracks. It now opens only when you ask for Amazon: signing in from Settings, playing an Amazon track, or importing an Amazon link.
- **Report Bad Match** reports only the track you picked.

## SoundCloud

- **SoundCloud plays in Parachord.** SoundCloud tracks used to open in your browser, because SoundCloud no longer lets apps stream its audio directly. Parachord now plays them in the app with SoundCloud's embeddable player, the one websites use, which needs no sign-in. It runs out of sight, and you control it from Parachord's playbar like any other track. Most independent uploads, mixes and remixes play in full. A track SoundCloud won't play outside its own site, or would only play as a 30-second preview, plays from another of your services instead, or offers to open it on SoundCloud.
- **Tries your other services first for tracks SoundCloud usually refuses.** When SoundCloud says a track is preview-only or blocked where you are, and another of your services has the same song, Parachord plays that one first, even if you rank SoundCloud higher. If nothing else has it, SoundCloud still tries.
- **Stays signed in.** SoundCloud signed you out about once an hour while a page was finding several tracks at once, and you had to connect it again in Settings. It now stays connected.
- **Dragging in a SoundCloud link works again, signed in or not.** Dropping a soundcloud.com track link on Parachord said "Could not load track metadata", because SoundCloud changed how it answers link lookups. The track plays now. It also works without connecting SoundCloud: Parachord reads the track's title, artist and art from SoundCloud's public link preview and plays it in SoundCloud's player. Finding SoundCloud tracks by search still needs a sign-in.

## Apple Music

- **Works again if you once saved a developer token.** If you pasted an Apple Music developer token into Settings at some point, Parachord kept using it after it expired (they last six months). Apple Music search fell back to a simpler one, previews stopped, and Settings said "Setup required". Parachord now skips an expired token and uses a current one.

## Spotify

- **Setup says Premium is needed.** Since February 2026, Spotify runs the developer app you create for Parachord only while the account that created it has Spotify Premium, and stops it if Premium lapses. Spotify's setup steps in Settings now say so.

## Home, friends and links

- **Home suggestions stay put.** Album and Artist Suggestions no longer fetch a new batch every time you open Home; press Refresh for more. A setting brings the old behavior back: **Settings → General → Discover → Refresh Home suggestions on every visit**.
- **Friend links keep their time period.** `parachord://friend/…` links ignored `?period=` and couldn't open the Top Albums tab; both work now, and copied links include them. Thanks to @theli-ua for reporting it.
- **Friend and playlist links open.** `parachord://friend/…` and `parachord://playlist/…` links did nothing.
- **Album links from Copy Link work.** Copying an album page's link could give an Achordion link that went nowhere: it named the specific release MusicBrainz had loaded instead of the album. It now names the album.

## Sync

- **Deletions you make on Spotify, Apple Music or ListenBrainz stick.** With the new sync turned on, a track you deleted on the service came back on the next sync. It's removed everywhere now. The same fix stops a track that never finished syncing from being deleted from your own playlist.

## Linux

- **Packaging guide for distributions.** `docs/setup/LINUX_PACKAGING.md` covers building from source, which Electron to use, what the build downloads, and runtime needs. Building on Linux doesn't need a compiler. Thanks to @ennqueue for asking for it.
- **The real app icon, and `parachord://` links,** in the Linux packages: they shipped Electron's default icon, and links didn't open the app.

---

# Parachord v0.9.11

**Release date:** 2026-10-30

> Fixes the unstyled window in 0.9.10. If you're coming from 0.9.9, everything in 0.9.10 below is new to you as well.

---

## Fixed

- **The window is styled again.** 0.9.10 shipped with almost all of its styling missing, so icons filled the window and nothing was laid out. The app itself worked; the stylesheet built for the release was nearly empty. Thanks to @prcutler for reporting it within minutes.

---

# Parachord v0.9.10

**Release date:** 2026-10-30

> A faster, steadier Parachord. The pinwheel and the freezes many of you hit are fixed: the app no longer rewrites one big file on every save, pages only redraw when their own content changes, and big local libraries (especially on spinning hard drives) no longer lock the window. Plus Discord Rich Presence, Amazon Music playlists of any length, Bandcamp links that point at the right song, and covers that come back when a cached image goes dead.

---

## Speed and freezes

- **No more pinwheel on save.** Parachord kept its caches and playlists in one settings file and rewrote the whole thing on every save, which locked the app for a moment each time. Big caches and playlists now live in their own files. Your data moves over automatically on first launch.
- **Pages redraw only when their own content changes.** Collection, Home, playlists, artist pages and Search used to redraw on every change anywhere in the app, such as a track resolving in the background. The Songs list in Collection is no longer rebuilt on each redraw either, which mattered for libraries in the tens of thousands.
- **Local libraries on slow disks.** Checking your music folder for changes held up the app while it worked, and on Windows that froze the whole window. The app also re-read the whole folder every time its window lost and regained focus. It now works in the background in small steps, and only switches to its slower background check after two minutes away.
- **Big local libraries load faster.** Artwork checks run in one batch, a changed file updates just that row instead of reloading the whole library, and the five-minute background check only reloads when something actually changed. Artwork lookup now runs for libraries over 10,000 tracks too, one album at a time, where it used to be skipped.
- **Album and artist pages no longer wait behind a background job.** Filling in missing album track counts used to compete with the pages you open for MusicBrainz lookups (one per second), and it started over at every launch. It now runs in the background lane, saves in batches, and remembers albums MusicBrainz doesn't have.
- **Concerts and Fresh Drops open from what they found last time**, then update in the background. Right after launch, both used to start from scratch: Concerts showed its loading state and fetched everything again, and Fresh Drops ran its full MusicBrainz scan at every start. Saved results that had gone stale were also never refreshed until you pressed refresh. Concerts also refreshes faster, because each concert service (SeatGeek, Ticketmaster and the rest) now has its own queue instead of waiting behind the others, and Fresh Drops no longer looks up every one of your artists on MusicBrainz again at each launch.
- **When MusicBrainz is down, Parachord says so.** Opening an album during a MusicBrainz outage used to jump to the artist's page with "Network error - please check your internet connection", even though your connection was fine. Now the album page stays open, says MusicBrainz couldn't be reached (or is busy), and offers Try Again. Parachord also waits properly between retries instead of firing them back to back, and no longer repeats the same lookup up to nine times.
- **Albums open even when MusicBrainz can't help.** When MusicBrainz is down or doesn't know an album, Parachord now gets the track list from Apple Music's public catalog (no account needed), Spotify, Amazon Music, Bandcamp, your own local files or your Subsonic server, and the album page says where it came from. If MusicBrainz is just slow, the album shows that track list after a few seconds instead of waiting, and MusicBrainz's list takes over once it arrives. Search also shows albums from these during an outage. Albums found on Spotify or Apple Music in search, and some albums on artist pages, used to never open at all; they do now.
- **Albums opened from the playbar or your Collection keep their cover while they load**, and open faster when you've just queued them.
- **Artist bios load even when MusicBrainz is down.** Parachord used to find an artist's Wikipedia article through MusicBrainz, so during an outage the Biography tab spun and then came up empty. It now asks Wikidata directly. A bio the player has already loaded also opens instantly on the artist page instead of being fetched again. And when a Wikipedia article opens with just a sentence or two, the bio now includes the article's history, without its member lists, discography or reference sections.
- **Amazon Music playback no longer churns the UI.** Small bitrate changes during a track were re-rendering the app every few seconds.
- **Amazon Music searches are much faster.** Every Amazon search used to load a full page of Amazon's web player, one at a time, so resolving a playlist paid that cost for every track. Parachord now reuses the search request Amazon's page already made, and runs several at once, so a burst of searches shares a single page load. Resolving a playlist, opening albums and finding artist photos on Amazon all speed up.

## Discord Rich Presence

Turn it on in **Settings → General → Discord Presence** and your Discord profile shows what you're listening to: title, artist, album, the cover, and a progress bar. It only shows while a track is playing, and covers are only sent when Discord can fetch them publicly. A cover from a server that puts a password or token in its address (Plex, Subsonic) is never sent; you get the Parachord logo instead.

## Amazon Music

- **Playlists of any length.** Imports used to stop at the first 100 tracks; a 977-track playlist now comes in whole. Tracks Amazon has delisted are skipped, and the count shows the difference.
- **Share links work**, including `music.amazon.com/user-playlists/…` links for playlists you made yourself.
- **Better search.** Search reads Amazon's own search results instead of scraping the page, and tries both word orders, so songs Amazon only finds with the artist first (or only with the title first) now resolve.
- **Clean titles.** Amazon puts "[Explicit]" inside track titles. It's removed now, so those tracks match other services and scrobble under their real name.
- **The version you asked for.** When Amazon listed a live cut, remix or karaoke version above the original, that's what played. Parachord now picks the exact track first, and only falls back to another version of it when that's all Amazon has.
- **Your OS shows the right track.** During Amazon playback, Control Center on macOS and the media flyout on Windows showed "Amazon Music" instead of the song, and media keys could pause Amazon's player behind Parachord's back. Both are fixed. On Linux there's now one media player entry instead of two.

## Playback and matching

- **Bandcamp links point at the song you're playing.** Bandcamp's search ranks covers, fan remixes and live versions alongside the original, and Parachord often took the first one: the Buy button could send you to a cover by someone else. Parachord now prefers the exact track, skips other versions unless you asked for one, and the Buy button won't link to them.
- **Same recording, same match.** When a result has the same ISRC or MusicBrainz recording ID as the track you asked for, Parachord treats it as an exact match, even when the service spells the title or artist differently.
- **Releases in non-Latin scripts.** On a Cyrillic, Chinese, Japanese or Arabic release, every track got the same internal id, so they all showed as playing and could play the wrong song. Each track is distinct now.
- **Deleted local files.** A track whose file is gone now plays from another service if it can, or says the file wasn't found, instead of claiming the file "could not be decoded".
- **Hi-res audio.** When a local file failed to play, the error told you to downsample hi-res FLAC or WAV. That advice was wrong: they play fine. It's gone.

## Local files

- **Remove Missing Files.** In **Settings → Local Files**, or from a track's right-click menu, you can remove files that are no longer on disk. A folder that can't be read (an unplugged drive, an offline share) is skipped and named, never treated as empty.
- **Library-only tracks** in the Collection's Songs tab offered "Remove from Collection" and then failed. They now offer Show in Finder/Folder instead.

## Album art

- **Dead covers come back.** When a cached cover image stops loading, Parachord looks it up again instead of showing a blank square. This covers album pages, Fresh Drops, Pop of the Tops and Critical Darlings.
- **Critical Darlings and charts** find covers for albums MusicBrainz doesn't know, by asking your services, iTunes and Deezer.
- **Fresh Drops** checks that a cover exists before using it, instead of remembering a guessed address for 90 days.
- **Loading skeletons** on Recommendations, and Critical Darlings' placeholders are now the same size as the cards that replace them.
- **Amazon Music and Subsonic logos** in plugin settings and on track badges.

## Artist pages

- **Discogs biographies read properly.** Bios from Discogs showed their raw markup: band members as `[a17632854]` and headings wrapped in `[b]` tags. Members, labels and releases now appear by name, and bold, italic, underline and links display as formatting.
- **Artist photos without a Spotify or Apple Music sign-in.** Artist photos on Home, Recommendations, Search, friends and in chat only came from Spotify or Apple Music, so without either you saw placeholders. Parachord now also asks your other services that have artist photos (Amazon Music among them), Deezer, Wikipedia and Discogs.

## Recommendations and sharing

- **Recommendations are recommendations.** When ListenBrainz hadn't made you a recommendation playlist yet (common for new accounts), the Recommendations page showed your own most-played tracks instead. Now it shows Last.fm's picks if you've connected it, or says that ListenBrainz needs a few weeks of listens first.
- **Last.fm friends who hide their listening.** A friend whose Last.fm profile hides recent listening looked broken: their card went quietly stale, and their Recent tab said it failed to load. Parachord now says they've hidden it.
- **Copy Link works for playlists.** Share → Copy Link on a playlist, and Copy link from a playlist's right-click menu, always said to sync the playlist to ListenBrainz first, even when it was. Synced playlists now copy their link.

## Settings

- **Local Server Port** (**Settings → General**). Spotify and SoundCloud sign-in, and the `parachord://` bridge used by Raycast, listen on port 8888. If something else on your computer already uses it, you can now pick another port (it takes effect after a restart), and Parachord tells you when it couldn't start on the one you chose. SoundCloud only accepts 8888 unless you use your own SoundCloud app credentials.

## Shuffleupagus

- **ChatGPT works with GPT-5 and the o-series**, and the Home page's Refresh button works with ChatGPT and Gemini again. A Refresh that fails now says so instead of quietly keeping the old suggestions.
- **Artists Shuffleupagus recommends in chat show their photos.** Artist cards in the chat only had a photo if Parachord had already loaded that artist's picture somewhere else; the rest showed a placeholder.

## Under the hood

- Electron 44 (castlabs, up from 39) and current versions of the app's dependencies.
- Two errors at startup fixed.
- ListenBrainz listens now record which Parachord version sent them (e.g. "0.9.10 (desktop)"), so a listen from the desktop app can be told apart from one sent by Parachord on your phone.
- Removed leftover code: the old Qobuz integration, an unused location lookup, and a Spotify permission Parachord never used.
- A large internal reorganization: the main process is split into modules, the interface is split into components, and plugins are generated from source in CI.

## Thanks

@theli-ua did a large share of this release again: Discord Rich Presence, Amazon Music playlist pagination, search and title cleanup, the OS now-playing fix for Amazon, the fix for non-Latin releases, the Electron update, and most of the internal reorganization. Thank you. Thanks also to @jphastings, whose Plex work is where the ISRC matching came from.

---

# Parachord v0.9.9

**Release date:** 2026-10-17

> Two new ways to play: Amazon Music, streamed inside Parachord, and your own Subsonic server (Navidrome, Airsonic, Gonic and friends). Album pages open the moment you click, Fresh Drops and Recommendations scroll smoothly, and AI-recommended tracks finally show their album art. Plus a Custom LLM option for Shuffleupagus, and a lot of fixes from a very productive week of contributions.

---

## Amazon Music

Parachord can now play Amazon Music. Enable the Amazon Music plugin, sign in with your Amazon account, and Amazon tracks show up in search, resolution and playback like any other service. Playback runs through Amazon's own web player inside Parachord, decrypted by the Widevine module that arrived in 0.9.8, so there is no Amazon desktop app to install or keep open.

- **Audio quality** is a setting in the plugin's section: Standard, Data Saver, or HD / Ultra HD (lossless, where your subscription includes it). Parachord measures what it is actually receiving and shows it when you hover the title in the now-playing bar.
- **Playlist import** works for `music.amazon.com/playlists/…` links, from the import dialog or a `parachord://play/playlist` link.
- You need an Amazon Music subscription for full tracks, and this needs the signed release builds (the ones from the Releases page), not a local build from source.
- I tested this on a Mac. Reports from Windows and Linux are welcome on [#983](https://github.com/Parachord/parachord/pull/983).

## Subsonic servers

If you run Navidrome, Airsonic, Gonic, or anything else that speaks the Subsonic API, Parachord can search it and stream from it. Enable the Subsonic plugin, enter the server address, username and password, and your library is a source like any other. Sign-in uses Subsonic's token scheme, so your password is never sent in a URL. Hovering the title in the now-playing bar shows the file's codec, bit rate and sample rate as the server reports them.

## Album pages open instantly

Clicking an album used to show nothing for a second or more, sometimes much longer, before the page appeared. Parachord was waiting for MusicBrainz, which allows one request per second, before changing views, and hover previews were queued ahead of your click. Now the page appears at once with the title and cover, the tracks follow, and an album you have opened before comes straight from the cache with no request at all. This applies to Fresh Drops, Charts, Critic's Picks, the home page cards, and the album art in the now-playing bar.

- **The now-playing album art always opens the album page**, whatever you are playing from. It used to work only when you had started playback from that album's page.
- **Smooth scrolling on Fresh Drops and Recommendations.** Both pages stuttered while tracks resolved in the background. Updates are now batched, and hovering a card no longer fires a lookup until the pointer rests on it.

## Album art everywhere

Every surface now uses the same artwork lookup, which ends with iTunes and Deezer as fallbacks. The visible effect: tracks suggested by Shuffleupagus, which used to render without covers, now get art like everything else.

## Custom LLM for Shuffleupagus

Shuffleupagus can now talk to any OpenAI-compatible or Anthropic-compatible endpoint, not just the named providers: LM Studio, vLLM, llama.cpp, OpenRouter, Ollama's `/v1`, or a hosted API with its own address. Set the API style, the base URL, an optional key, and a model (typed freely, with the endpoint's model list as suggestions). A Reasoning setting controls thinking on models that support it, and a model that spends its whole budget thinking no longer comes back as a blank reply.

## Local files

- **Network shares.** Seeking in a file on an SMB or NFS share failed with "the file may have been moved or deleted" while the file was right there. Seeks and transient read errors are retried; a genuinely missing file still fails cleanly.
- **Stream quality on hover.** Hover the title in the now-playing bar to see the exact parameters of what is playing (for example `FLAC · 44.1 kHz · 16-bit · 847 kbps`). Local files, Amazon Music and Subsonic provide this; other services show the title as before.
- **Adding a library no longer stalls the app.** Library enrichment used to sit in front of search, artist pages and even pressing play for minutes after launch. It now runs behind anything you ask for directly.

## Recommendations and discovery

- **Blocking works.** Telling Shuffleupagus to never recommend an artist, album or track now actually keeps it out of Recommendations, Fresh Drops, the home suggestions and chat. The chat also offers the block tool, as the prompt always claimed.
- **Fresh Drops** no longer silently skips artists when MusicBrainz is slow, and its unread badge (and the Concerts one) survives a restart.
- **Critical Darlings** are remembered between launches instead of reloading every time.
- **Concerts** stop tripping Ticketmaster's rate limit, which was leaving events out.
- **Artist radio links** (`parachord://play/radio?artist=…`) work; they used to fail quietly.

## Playlists and sync

- **"Local only" stays local.** Editing the tracks of a playlist marked local only used to switch sync back on for it.
- **Export as XSPF** is reachable: from the playlist's Share menu, from the playlist's right-click menu, and as "Save to file" in the queue save dialog.
- **The Library Sync window and its "Sync Now" button** are reachable again.
- Playlists mirrored from a web address are fetched with size and address checks, and a streaming-service playlist page is no longer mistaken for one of them (that caused an "Import Failed" message at startup for a playlist that had imported fine).

## Under the hood

- While ListenBrainz's MBID mapper is down (it has been since late September), Parachord falls back to the ListenBrainz labs lookup, so scrobbles keep their MusicBrainz IDs and ListenBrainz playlist sync keeps working.
- Album tracklists from MusicBrainz are cached, so reopening an album costs no request.
- Skipping tracks no longer pauses your Spotify session when Parachord is playing from somewhere else.
- The "Track Re-resolved" dialog names the service that failed.
- The MCP server's `seek`, `get_position` and `block_recommendation` tools, and its playlist tools, work; they were advertised but not wired up.
- Plugins are now generated from source files, so a plugin update cannot drift between the bundled copy and the marketplace.

## Thanks

Most of this release came from @theli-ua: Amazon Music, the Subsonic resolver, Custom LLM and its reasoning support, stream quality on hover, the network-share fix, the unread-badge fix, and the plugin build pipeline. Thank you.

---

# Parachord v0.9.8

**Release date:** 2026-10-11

> Apple Music should now play full tracks on Windows and Linux, not just 30-second previews. Spotify on Windows stops skipping through albums in silence, and media controls on Linux behave the way you'd expect.

---

## Full Apple Music tracks on Windows and Linux

On Windows and Linux, Apple Music only ever played 30-second previews. The cause turned out to be deeper than sign-in: the version of Electron Parachord was built on (the engine underneath the app) can't play copy-protected music at all. Parachord is now built on a version of Electron with Google's Widevine content protection, the same technology Chrome uses for Apple Music, Amazon Music and other streaming services, and its builds are certified to use it.

- The first time you launch this version, Parachord downloads Google's Widevine module in the background. That launch can take a few extra seconds; after that it's instant.
- This also lays the groundwork for more streaming services that need the same protection, on every platform.
- I tested full playback on a Mac but don't have Windows or Linux machines with Apple Music to test on. If it still plays only previews for you, please say so on [#882](https://github.com/Parachord/parachord/issues/882).

## Spotify fixes

- **Albums no longer skip in silence on Windows.** Right after you pressed play, Parachord checked what Spotify was playing. The Spotify desktop app takes a few seconds to wake up, so it answered "nothing", and Parachord took that as the track ending and skipped to the next one, all the way through the album. Parachord now waits for playback to actually start, and nudges Spotify once more if it hasn't.
- **No more endless Spotify sign-in loop.** With Library Sync open, signing in to Spotify could send you back to the consent screen again and again. That's fixed; if Spotify refuses a sync request for another reason, you'll now see the actual error instead.
- **Clearer setup steps.** The Spotify setup instructions now tell you to tick both **Web API** and **Web Playback SDK** when creating your Spotify developer app. Without the second one, playback can fail.

## Media controls on Linux

- **Pause no longer starts music.** Sending Pause while already paused (from a desktop widget, `playerctl`, or KDE Connect pausing for a phone call) used to start playback instead. Play and Pause now do exactly what they say.
- **One key press, one action.** A media key could reach Parachord twice and toggle twice, looking like nothing happened. Parachord now ignores the duplicate.

## Under the hood

- Plugin housekeeping: Parachord no longer re-downloads the SoundCloud, ChatGPT and Gemini plugins on every launch (or logs that it's "downgrading" them). A version mismatch in the plugin catalog made them look out of date.

---

# Parachord v0.9.7

**Release date:** 2026-09-23

> A reliability release. Your Mac and Windows PC now show what Parachord is playing — title, artist, artwork and working controls — in the system Now Playing widget. Search is steadier, and Bandcamp search works again.

---

## Now Playing on macOS and Windows

Parachord now tells your operating system what's playing. On macOS, the Now Playing widget and Control Center show the track's title, artist, album and artwork instead of just "Parachord Desktop", and the widget's play/pause and next/previous buttons control Parachord. The same information now appears in the Windows media overlay.

- A single media-key press now always acts once — it can no longer toggle twice and look like nothing happened.
- Apple Music playback through the native macOS player is now labeled **Parachord** (it read "Parachord MusicKit"), and so is the Apple Music permission prompt. Existing permissions carry over — no need to sign in again.
- Tracks that play in another app — YouTube and Bandcamp in your browser, or Spotify in the Spotify app — still appear under that app, which is where their controls live.

## More reliable search

Search could come back empty or with missing sections, then work fine a minute later. Parachord was sending MusicBrainz several requests at once for every search, and MusicBrainz has recently tightened how many it accepts. Parachord now paces its MusicBrainz requests and backs off politely when asked to slow down, so results fill in reliably. It also now identifies itself properly to MusicBrainz and ListenBrainz, as those services now require.

## Bandcamp search works again

Bandcamp started blocking the search page Parachord relied on, so Bandcamp quietly stopped finding tracks. Parachord now uses Bandcamp's search service instead — it finds more tracks and matches them more accurately. (This fix also reaches existing installs automatically the next time you launch Parachord.)

---

# Parachord v0.9.6

**Release date:** 2026-07-15

> Two focused improvements. Playback is now **lighter on your machine** — Parachord no longer redraws its whole interface on every progress-bar tick, so long listening sessions use less CPU and battery. And **Critical Darlings** moves to a new, more reliable data source as its old feed is retired — with no interruption to the list you see.

---

## Smoother playback

While a track plays, the progress bar updates several times a second. Parachord used to re-render its **entire** interface on every one of those ticks — a constant, invisible tax on CPU and battery. Now only the progress bar updates on a tick, so playback feels lighter and your fans stay quieter during long sessions. Nothing about how playback looks or works changes — it's purely more efficient under the hood.

## Critical Darlings: new source

The Critical Darlings page previously pulled from a third-party feed (RSSground) that's being retired. It now sources from **Achordion**, Parachord's companion discovery service. The switch is seamless: while Achordion's catalog fills in, the page stays full by blending in recent picks, and it converges to the new feed automatically as it grows. No action needed on your end.

---

# Parachord v0.9.5

**Release date:** 2026-06-30

> The headline: an all-new **opt-in sync engine** that finally makes playlists *multi-master* — edit on any service (or a shared playlist someone else owns) and your change rounds-trips everywhere, instead of one service always winning. It ships behind a preview-and-accept flow, so you see exactly what it would change before anything is written, and you can switch back anytime. Plus a deep batch of sync fixes that help **everyone** whether you opt in or not: playlists you follow no longer get duplicated as your own, Apple Music stops creating duplicate entries, track matching is more accurate, and ListenBrainz sync stops hammering MusicBrainz when it's slow. New animated startup, faster launch, and graceful handling of Spotify's new 6-month session expiry round it out.

---

## New: try the new sync engine (opt-in)

Classic sync treats one service as the source of truth — edits elsewhere get overwritten. The **new sync engine** treats every copy of a playlist as equal: an edit on Spotify, Apple Music, ListenBrainz, *or* a collaborative playlist owned by someone else all merge together and propagate to your other services.

It's opt-in and cautious by design:

- **Settings → General → "Use new sync" → Preview.** Parachord runs the new engine against your library **without writing anything** and shows you the exact diff — every track it would add or remove, per service.
- **Nothing changes until you click Accept.** If the preview looks wrong, there's a "Report a problem" button instead.
- **Reversible anytime** with "Switch back to classic."
- **Per device.** Each device opts in separately — if you use Parachord in more than one place, switch them all so they stay in lockstep (the preview reminds you).

Highlights it unlocks: **collaborative playlists round-trip** (your edits to a playlist someone shared with you push back to the original), and **playlists you only follow stay mirror-only** (read in, never re-created as your own).

## Sync got more accurate and more reliable — for everyone

These land regardless of whether you opt into the new engine:

- **No more duplicate copies of playlists you follow or collaborate on.** Following a Spotify playlist (or collaborating on one someone else owns) could spawn a second copy *authored by you* that reappeared even after you deleted it. That's fixed at the source, and existing duplicates can be cleaned up from the sync settings.
- **More accurate track matching.** Sync no longer guesses a wrong-song match when it can't find an exact one (e.g. resolving "Intro" by The xx to a different artist's "Intro"). Apple Music now matches by ISRC in *your* storefront, so you stop getting duplicate Apple Music entries for the same recording.
- **ListenBrainz sync is far gentler on MusicBrainz.** When the LB mapper is slow or down, sync now paces its lookups and remembers misses (instead of re-querying every un-findable track every cycle), and retries transient failures with backoff. ListenBrainz playlist pushes no longer give up on a single hiccup.
- **Spotify rate-limit backoff.** If Spotify hard-limits requests, Parachord now stays backed off instead of re-hammering and prolonging the limit.

## Better track matching across the app, via ISRC

Parachord now captures the **ISRC** (the standard recording identifier) from Spotify, your local files (ID3/Vorbis/MP4 tags), and Apple Music, and uses it everywhere it matters — loving a track, scrobbling, and sharing all resolve to the *right* recording more often. Notably, this keeps loves and scrobbles resolving even when the MusicBrainz mapper is having an outage.

## Spotify session expiry, handled cleanly

Spotify is introducing a **6-month limit on sign-ins** (effective 2026-07-20). When your session expires, Parachord now cleanly detects it, clears the dead session, and prompts you to reconnect — instead of silently failing to sync. Redundant token refreshes are also collapsed so a burst of activity doesn't stampede Spotify's auth.

## New startup experience + faster launch

- A new **animated wordmark splash** on launch, with a smooth hand-off into the app.
- **Faster cold start** — the app no longer waits on a release-notes fetch before becoming interactive, and uses a startup code cache.
- **The window no longer jumps** on open — its size and position are remembered between launches.

## Smaller fixes

- **AI Chat:** links in messages are now clickable, and you can select and copy message text.
- **Fresh Drops** no longer lists release-groups more than two weeks out, so "new releases" actually means new.
- **Share links** open the right thing: a Spotify / Apple Music / SoundCloud playlist URL now plays directly, and the new smart-link redirector works on iOS.
- **Plugins** screen shows a loading skeleton instead of a "Loading…" line.
- **Gemini** API-key errors now explain what to enable and link straight to the key-creation page.
- **Linux:** media-key / now-playing (MPRIS) initialization fixed. **Apple Music** re-injects your user token correctly when checking auth status.

---

# Parachord v0.9.4

**Release date:** 2026-06-05

> A Linux release. Three Linux blockers from the last few months land together — Apple Music sign-in finally works, `playerctl` and KDE/GNOME media widgets see Parachord with full now-playing metadata via MPRIS, and the AppImage MCP config path is now stable across restarts. Plus a batch of sync fixes that benefit every platform: tracks you remove from Collection actually stay removed, Daily Brew auto-updates instead of nagging you, and ListenBrainz scrobbles now carry source URLs + MBIDs so the rest of the LB ecosystem knows where you streamed from.

---

## Linux: Apple Music, media keys, and a stable MCP path

Three independent issues that all blocked Linux users land in this release:

- **Apple Music sign-in works on Linux and Windows.** The MusicKit JS auth popup never worked on these platforms because Electron's session-level "block third-party cookies" gate prevented the popup → parent handshake. Parachord now opens a dedicated browser window against `beta.music.apple.com` directly, harvests the auth cookies on success, and reinjects the user token into the main window's MusicKit JS instance. Library sync runs end-to-end. Verified across five test rounds with two Linux testers (Fedora + Arch). Thanks @dyland84 and @moop250.
- **Linux media keys + DE widgets via MPRIS.** Parachord now registers on `org.mpris.MediaPlayer2.parachord`, so `playerctl`, KDE Plasma media widget, GNOME media widget, and any other MPRIS client sees now-playing track metadata (title, artist, album, art) and routes play / pause / skip / previous controls. The existing `globalShortcut` media-key path still works; MPRIS adds a second dispatch path that DEs typically prefer. (v1 limitation: the progress slider in DE widgets is read-only — interactive seeking via MPRIS is a follow-up.)
- **AppImage MCP config path is now stable.** AppImage mounts itself at `/tmp/.mount_<RANDOM>/` on every launch, so the MCP `stdioPath` Parachord exposed via Settings was going stale on every restart. The bridge is now extracted to `~/.config/Parachord/mcp-stdio.js` once per launch — copy that path into your MCP client config once and it stays valid across restarts and upgrades. Thanks @theli-ua for the precise repro.

## Removed tracks stay removed

Tracks you delete from your Collection no longer silently reappear on the next sync. Two intersecting bugs caused this:

- The Spotify `removeTracks` provider was hitting a non-existent `/me/library` endpoint instead of `/me/tracks` — a regression in an earlier "unified library API" attempt. Local removal succeeded but the remote DELETE silently failed, so the next sync re-imported the still-present track from Spotify.
- Apple Music has no public-API removal endpoint at all (their library DELETE returns 401), so AM-sourced track removals were guaranteed to revert on the next sync no matter what we did.

Fixed both. The Spotify endpoint now hits `DELETE /me/tracks` with the correct body. For Apple Music — and as defense-in-depth for any future Spotify failure — a new **track-level tombstone** mechanism persists every "user removed this on purpose" intent keyed by `(provider, externalId)`. The sync diff filters remote items against this list before adding, so user intent stays sovereign regardless of whether the remote-remove API works.

Tombstones expire after 365 days of no sync confirming the remote still has the track, and clear automatically when you re-add the same track via the UI.

## Daily Brew (and friends) update silently

Spotify's algorithmic playlists — Daily Brew, Discover Weekly, Release Radar, Daily Mix N, Daylist, New Music Friday — used to flag the "pull updates" banner every morning when their content rotated. Pure UX nag for content you can't meaningfully reject or edit.

Sync now detects Spotify-curated playlists (those owned by Spotify itself rather than your account) and silently auto-adopts their daily updates. No banner, content refetches in the background, tomorrow's Daily Brew shows up tomorrow. The banner still appears for your own playlists where local-edit conflicts are real and worth your confirmation.

## Phantom macOS Apple Music re-auth dialog gone

The native macOS "Sign in to your Apple Account" dialog used to pop up unexpectedly during routine sync runs, asking for re-authentication that wasn't actually needed. Root cause: the native MusicKit helper was passing `.ignoreCache` to every user-token fetch, forcing a server round-trip that Apple sometimes responded to with a sign-in prompt.

Fixed: only the explicit recovery path (after Apple returns 401 on a real request) busts the cache. Routine fetches use MusicKit's local token cache and stay quiet.

## ListenBrainz scrobbles carry source URLs and MBIDs

Every Parachord-emitted ListenBrainz scrobble now includes:

- `origin_url` — the URL of the source you actually streamed from
- `music_service` and `music_service_name` — canonical hostname + label
- `spotify_id` — when you have a verified Spotify source on the track
- `recording_mbid`, `release_mbid`, and `artist_mbids` — when known

Two benefits:

1. **LB profile UX.** Scrobble rows can render "Listen on Spotify / Apple Music / etc." links from the source URL the user actually heard.
2. **Achordion match cache.** The shared community track-links cache can key by MBID for any Parachord-played LB-scrobbled track, even when the achordion submit plugin's confidence gate excluded it.

## MCP `seek` tells you where it actually went

The MCP `seek` tool used to report the requested offset as `confirmedMs` even if the audio engine clamped to a different position (end-of-track, DRM boundaries, edge cases on some Apple Music tracks). The Apple Music paths now query the engine for the actual position after the seek and report that. Thanks @gjtorikian for the careful PR review that surfaced this.

## Smaller things

- **`canShortCircuitPlaylistUpdate` log line.** Short-circuited playlist updates are now distinguishable from "never reached" in sync traces — useful when debugging "why didn't sync update playlist X."
- **Three-`if` Apple Music seek branch documented as intentional.** The seek path tries native → MusicKit JS → preview audio as independent branches (not else-if) so each branch can silently recover when a more-preferred engine is unreachable. Now there's a comment explaining why.
- **Mobile-parity rule documented in CLAUDE.md.** The implicit pattern of filing parachord-mobile parity tickets alongside desktop changes is now a documented process rule. Catches cross-platform drift before it hits sync corruption.

---

# Parachord v0.9.3

**Release date:** 2026-05-21

> A performance release. The background sync subsystem that used to spike CPU to 120% and pinwheel the UI for tens of seconds is rebuilt around eight reinforcing fixes; the last few unscrolled track lists are now virtualized; Library art appears on first paint instead of after a warmup loop; and the collection file is now corruption-resistant. ListenBrainz playlist sync ships as a new feature too, with multi-platform collaboration as the marquee.

---

## Background sync stops fighting the rest of the app

The biggest behavioral change in this release. Earlier versions could pin a CPU core for tens of seconds during background sync, lock the UI with a pinwheel, glitch playback timing, and — for users who interacted with the app while sync was running — kill the in-flight sync entirely. Rebuilt around eight reinforcing fixes:

- **Skip unchanged playlists on inbound updates.** When local and remote snapshot IDs already match, sync just bumps the timestamp and moves on — no spread-rewrites for playlists that haven't drifted. New log line so you can tell "short-circuited, no work" apart from "never reached" when debugging.
- **Concurrency cap on resolver searches.** Non-Apple/Spotify resolvers (Bandcamp, SoundCloud, YouTube, etc.) now share a global limiter — 4 concurrent, 100ms gap, exponential backoff on throttle. Stops the "374 local files all fire a Bandcamp search at once" pattern that pinned CPU on every library load.
- **Push loop yields to idle.** The renderer-side per-playlist push loop wraps each iteration in `requestIdleCallback` so it only does work when the renderer is otherwise quiet. Sync no longer competes with scroll/animation/click handling for the main thread.
- **Cancel-on-focus, correctly.** When you cmd-tab back from another app mid-sync, sync now aborts at the next safe yield point and writes the partial result instead of hanging the UI for tens of seconds. Importantly: cancellation only fires on actual blur → focus transitions now, not on every in-app interaction. Earlier versions were canceling sync on every sidebar click, panel switch, and DevTools focus event — effectively starving sync for any user who actively used the app.
- **Cancel honored inside library fetches.** Spotify's paginated library fetch now checks the cancel signal at every page boundary. Cmd-tab-back no longer gets stuck waiting for the next 50-track API page to land.
- **Per-provider playlist mutex.** Two code paths (background timer + post-wizard sync) used to race for the same playlist creation, occasionally creating duplicate remotes. They now coordinate via a per-provider mutex.
- **Playlists are synced in staggered batches.** Instead of churning all selected playlists every 15 minutes, the inbound loop processes a small batch per cycle, oldest-stale first. A user with 50 playlists rolls through the whole set in ~2.5h worst-case rather than pinning a CPU core every quarter-hour. Manual "Sync Now" still does everything immediately.
- **Hosted-XSPF poll yields to idle.** The 5-minute external playlist check now runs during a quiet renderer frame instead of fighting whatever else is on the main thread.

Net effect: open the app, work, sync happens while you're away. No spinning fan when you walk back to your desk, no killed sync because you clicked the sidebar, no playback hitches mid-track.

## Faster track lists, everywhere

Virtualization now applies to the last few places that were still rendering every row:

- **Library tracks list.** Previously sluggish on libraries of 10k+ tracks; smooth at any size now.
- **Playlist tracks.** Long playlists no longer jank when you scroll.
- **Search results.** Big result sets render incrementally.

Combined with the row-memoization work from v0.9.2, scrolling and navigation on large libraries should feel substantially snappier.

## Library album art appears on first paint

Tracks loaded into the Library view now surface album art from three sources immediately instead of waiting for play-time resolution:

- **Folder art** (`cover.jpg` / `folder.jpg` next to your audio files).
- **Embedded art** baked into ID3 tags (when the cache file has been previously extracted).
- **Cover Art Archive art** that was fetched and cached during a previous playback session.

Previously only the play-time resolver path saw all three — bulk Library loads saw none of them, so well-tagged collections showed placeholders even though the art was on disk. Mature collections will notice the difference most.

## ListenBrainz playlist sync (new)

You can now connect ListenBrainz as a full playlist sync target alongside Spotify and Apple Music, with **cross-service collaboration** as the marquee.

- **Push and pull playlists.** Local playlists mirror to LB; LB playlists pull into Parachord. JSPF format on the wire, recording MBID as the per-track identifier.
- **Multi-platform collaboration.** A Spotify user and an Apple Music user can share an LB playlist where either's edits propagate to both streaming services via LB as the hub. Bob edits on Apple Music → LB picks it up → Alice's Parachord pulls and pushes to Spotify. A "SHARED" badge in the playlist UI shows which playlists you're collaborating on.
- **Default private.** Playlists pushed to LB start private. Make them public on listenbrainz.org if you want others to see them.
- **MBID-required tracks** are surfaced clearly. Tracks without a resolvable recording MBID are listed so you can see what didn't push.

The sync setup wizard now includes ListenBrainz alongside the other providers.

## Achordion playlist mirror links

After any sync write that creates or updates a ListenBrainz-anchored playlist, Parachord pushes the LB MBID and its mirror links (Spotify, Apple Music) to Achordion. The result: a public `https://achordion.xyz/playlist/<mbid>` URL where anyone can see all the streaming-service mirrors of a shared playlist in one place — handy for sharing a collaborative playlist across services when each collaborator uses a different one.

Apple Music mirror links are now included for any iCloud-synced library playlist — earlier versions had to omit them because the library URL form (`/me/library/playlists/<p.X>`) only works for the owner. The fix builds the public-share form (`/playlist/<slug>/<pl.u-XXXX>`) using the playlist's catalog `playParams.globalId`, which any Apple Music user can open.

Playlist share URLs in the app also now point through Achordion for the same reason — richer metadata, single canonical link.

## Hosted XSPF playlists no longer duplicate on sync

If you imported the same hosted XSPF URL on both desktop and Android, sync used to create two remote copies. Fixed: `syncedTo` and `sourceUrl` are preserved across re-imports, so the second device recognizes the first device's already-synced mirror and reuses it instead of creating a duplicate.

## Collection file is corruption-resistant

`collection.json` is now written via an atomic-rename pattern (write to `.tmp`, then rename). If the app crashes or is force-quit mid-write, the canonical file is left in either the old or new state — never partially written. The "Unterminated string in JSON at position N" load failure that some users were hitting after force-quits is gone.

## Smaller things

- **Diagnostic logs around sync.** Local/remote track counts and snapshot previews are logged when a "has updates" diff fires, so it's easier to tell whether a flagged update is real or noise.
- **ListenBrainz username caching** avoids redundant token-validate calls — two per sync cycle instead of two per friend.
- **Heal pass for imported playlists with the wrong `syncedFrom` resolver** runs on every startup. Fixes a class of corruption that a now-removed code path used to introduce; cross-platform sync is more robust as a result.
- **Auto-creating LB mirrors of local playlists is opt-in.** Previously this happened silently for some playlist shapes; now it requires an explicit toggle.
- **Removed log spam** around Apple Music false-positive "has updates" detection.

---

# Parachord v0.9.2

**Release date:** 2026-05-08

> Goodbye, "beta." Build numbers drop the suffix starting with this release. Same Parachord, cleaner version string.

---


## Achordion: community-powered match cache

Parachord can now contribute verified resolver matches to [Achordion](https://achordion.xyz), a shared community cache of "this track on MusicBrainz = these streaming URLs." After a track plays at high confidence, its match is submitted so other Parachord users can skip the search step on the same track. No personal data is sent.

- Ships on by default. Disable via the Plugins tab if you'd rather not contribute.
- New **"View on Achordion"** right-click options on tracks, albums, and artists.
- Share links and embed codes now go through Achordion for richer metadata and faster lookups.

This is the **submit** half. The **consume** half — skipping live resolver searches when Achordion already has a hit — is coming next.

## Faster, especially on big libraries

A package of performance work, with the biggest wins on libraries with thousands of local files:

- **Cold launch is noticeably snappier.** Heavy work (album art cache, artist data, Apple Music init, marketplace sync) now hydrates in the background instead of blocking the window from opening.
- **Importing huge local libraries no longer freezes the app.** One user reported a 150k-track library locking things up for tens of seconds — that path is now smooth, with a progress toast so you know what's happening.
- **Embedded album art shows up immediately.** If your local files have art baked into their ID3 tags or a sibling `cover.jpg`, it now appears in the library list right away instead of only when you play the track.
- **DevTools is usable again.** Removed render-path log spam that was making the console unreadable on big libraries.

## Album page fixes

- Tracks now resolve correctly when you navigate directly to an album page (previously, some album views appeared empty).
- Two slowness bugs in album resolution are gone — pages load substantially faster on slower connections.
- Albums where no resolver could match any track now grey out the unavailable tracks, so you can tell at a glance what's reachable on your enabled providers.

## Smarter, calmer track resolution

The background work that figures out where each track is playable on your enabled services has been retuned to do less work, in a smarter order:

- **Tracks you're looking at resolve first.** Whatever's on screen — the album you just opened, the playlist you're scrolling, the artist page you're browsing — gets priority over background pre-resolution. Hovered tracks jump the line; queued tracks jump even higher.
- **No more flooding on album/release pages.** A bug was causing every track on a release page to fight for resolution at once, racing against your queue and slowing both down. Visible tracks now resolve in order; off-screen tracks wait their turn.
- **Less churn at idle.** Background pre-resolution no longer constantly re-checks tracks that already have a confident source — it focuses on the unresolved ones and goes quiet when there's nothing to do.
- **Stale match scores are re-evaluated on launch** so tracks resolved before the v0.9.1 confidence fixes get the benefit without you having to replay them.

The net effect: less network and CPU activity, faster results where you're actually looking, and fewer mystery "No Source Found" dialogs from cached scores that no longer apply.

## Listen-along works again

Starting listen-along from the friends sidebar was silently failing for some friends after the v0.9.1 confidence-scoring changes. Fixed — listen-along is reliable again, including for tracks with non-Latin titles (Japanese, Cyrillic, etc.) which were also being dropped.

## Better bug reports

Settings now has a **"Copy Diagnostic Log"** button that grabs the last 2,000 log lines from this session. If you hit a bug, please attach the output to your bug report — it tells us a lot more than a screenshot.

## Cache cleanup

Fixed a subtle issue where some tracks appeared as "no resolver found a match" forever, even after upstream resolvers were fixed. Affected tracks now re-resolve cleanly once on next play.

## Smaller things

- "Copy link" hover button removed from Critical Darlings and Charts — it was crowding the UI.
- Library scan now toasts progress so you can navigate away from the scan screen and still see what's happening.

---

# Parachord v0.9.1-beta.4

**Release date:** 2026-05-05

---

## Resolver matching reliability

A regression in the resolver-confidence logic was attaching wrong-artist matches as playable sources. The badge would render but selection at click time would silently drop the bad match — leaving the user with a "No Source Found" dialog despite a resolver icon being visible. Hardened across multiple paths:

- **Both-axes match required** — `calculateConfidence` now requires title AND artist to containment-match (was title + duration; ignored artist entirely). Wrong-artist hits collapse to 0.5. Mirrors the Android client's earlier fix; both clients now share the same selection semantics. (#759)
- **0.6 confidence floor at source selection** — wrong-song sources are dropped before the priority sort runs.
- **All 8 resolution paths gated** — below-threshold sources never enter `track.sources` in the first place; no badge, no dropped-at-click surprise.
- **Stale cached confidence values re-scored on hydration** — fixes the "No Enabled Source" dialog firing on tracks whose cached entries had legitimate sources but pre-fix low confidences.
- **Badge dim is now relative-to-best** — when a track has both a 0.95 fuzzy match and a 1.0 direct-ID match, the 0.95 dims so users can see at a glance which resolver has the strongest match.

## Scrobbler & loved-tracks push

- **Love-push toggle now persists across restarts.** `scrobbler_love_push_enabled` and `love_pushed_keys` were missing from the IPC store whitelist — writes were silently blocked at the IPC layer with the warning swallowed by the renderer. Toggle appeared to "uncheck itself" on every restart, and the backfill kept re-pushing the same loves because its idempotency cache never persisted. Existing user state self-heals on the first toggle re-check after upgrade.
- **Last.fm scrobbling tolerates transient auth errors.** Last.fm occasionally returns error code 9 ("Invalid session") during transient backend hiccups (rate-limit windows, replication lag). Previously, a single such blip cleared the session and forced re-authentication. Now requires 3 consecutive auth errors before clearing; any successful API call resets the counter. Below threshold, scrobbles get queued for retry instead of dropped.

## Protocol command UX

Slow `parachord://` commands (play/album, play/playlist, play/radio, listen-along, etc.) used to leave the app appearing unresponsive for several seconds while the URL resolved into a tracklist. Three improvements:

- **Acknowledgment toast** at the URL handler entry: "Loading album…", "Loading playlist…", "Loading radio[: name]…", "Looking up \"X\" by Y…", "Importing…", "Opening chat…", "Connecting to <user>…". Held for 30s so it stays visible through cold-cache resolution (URL fetch + JSPF parse + lookahead resolve, can take >5s).
- **Playbar shows loading state immediately.** Prior track info clears and a shimmer placeholder appears with the best-known title — no more lingering "currently playing" info during the gap.
- **Failed protocol commands clear the placeholder** instead of hanging on "Loading…" forever.

## Auto-skip on playback failure

In spinoff/radio sessions and queue auto-advance, a single unplayable track no longer interrupts playback with a modal. All 8 failure dialogs in `handlePlay` (No Source Found, No Enabled Source, Local Playback Error, SoundCloud Not Connected, SoundCloud Playback Error ×2, Track Re-resolved) auto-skip + advance when in an auto-advance context. User-initiated single-track plays still surface the dialog so you know what failed.

## Radio Mode C reliability

`parachord://play/radio` (externally-curated radio with `?url=` or `?tracks=`+`?refill=`) now pre-resolves the next 2 lookahead tracks before handing the first to handlePlay. Without the lookahead, on heavy-CPU systems track 2's resolution could miss the auto-advance window when track 1 ended — handlePlay would fall into the on-demand resolution path and race against the previous track's teardown, producing a "skip after a couple of seconds" symptom. Bounded ~1s of extra latency before the first track plays buys deterministic auto-advance.

## "Open Resolver Settings" button (#762)

When the "No Source Found" / "No Enabled Source" dialog DOES legitimately fire, it now has a one-click **Open Resolver Settings** button alongside OK — no more hunting through Settings → Plugins manually.

## Resolver scheduler & priority work

- **Release page no longer floods `resolveTrack` on load.** The bulk loop that resolved every album track at once (uncoordinated with the scheduler, racing against queue/hover priority) is gone. Visible tracks resolve at page priority via the existing IntersectionObserver-driven context; below-fold tracks resolve through background pre-resolution when the scheduler is idle.
- **Page coverage audit:** queue (priority 1), hover (2), pool/spinoff (3), collection / release / playlist / search / recommendations / charts-songs / history / top-tracks / friend-history (all 4), pinned friends sidebar (5), background (6).

## Other

- `showToast` now accepts a `duration` option (in ms) to override the 3s/6s default — used by protocol acknowledgments.
- Confirmation dialogs now support an optional `actionButton: { label, onClick }` — used by the resolver-settings shortcut above; available for any future "fix this" dialog.
- Silenced harmless "updateVisibility called for unregistered context" warning that fired during page-navigation transitions when the IntersectionObserver microtask raced the context cleanup/re-register.

---

# Parachord v0.9.0-beta.7

**Release date:** 2026-04-08

---

## Dynamic Model Fetching for AI Plugins

AI plugin model dropdowns now auto-populate from each provider's API instead of shipping hardcoded model lists that go stale.

- **Ollama** — fetches installed models from the local server (`/api/tags`); no more outdated Qwen 2.5 / Gemma 2 entries
- **ChatGPT** — fetches available models from OpenAI's API, filtered by a blocklist to exclude non-chat models (embeddings, DALL-E, Whisper, TTS, etc.)
- **Gemini** — fetches models filtered by `generateContent` capability
- **Claude** — stays curated (Anthropic has no list-models endpoint)
- **Fallback options** — if the fetch fails or no API key is configured, a small curated list is shown
- **Refresh button** — manual re-fetch via ↻ button next to the model label
- **Auto-fetch** — models load automatically when opening plugin settings or after saving an API key/endpoint

## Shuffleupagus AI Chat Improvements

- **Share prompt button** — hover over any of your chat messages to copy a shareable link (`parachord.com/go?uri=parachord://chat?prompt=...`) that works in GitHub Discussions, social media, and anywhere else
- **Queue deduplication** — if the AI model returns multiple `queue_add` calls in one response, they're merged into a single call to prevent adding N× the requested tracks

## Bug Fixes

- Fixed Gemini plugin using deprecated model IDs (`gemini-2.0-flash-001-001`) — updated to 2.5 series (#733)
- Fixed Gemini tool calls failing with "function_response.name cannot be empty" — tool result messages now include the function name (#734)
- Fixed Edit ID3 Tags missing from context menu for multi-source local files
- Fixed playlist sync pull button silently failing
- Fixed sync banner persisting after pull/push
- Fixed background sync overwriting pulled playlist state on disk
- Fixed Spotify redirect URIs not selectable in setup steps (#738)

## Other Changes

- Removed score sort option from Critical Darlings
- Raycast extension: updated install directions for store launch

---

# Parachord v0.9.0-beta.6

**Release date:** 2026-04-01

---

## Shuffleupagus AI DJ — Playlist Management

The AI DJ can now browse, reorder, add to, remove from, rename, and delete your playlists via 7 new tools — all gated behind the existing "Share my data" opt-in setting.

## Duplicate Playlist Cleanup

- **One-click duplicate removal** — new "Clean Up Duplicates" button in Settings > General > Library Sync fetches all remote playlists, groups by name, and deletes duplicates (keeps the copy with the most tracks)
- **Local reference cleanup** — stale syncedTo/syncedFrom pointers to deleted playlists are cleaned up automatically

## Bug Fixes

- Fixed Apple Music sync creating thousands of empty duplicate playlists during background sync — three-layer guard: partial-response detection skips clearing when >30% of playlists appear "missing"; playlist creation now persists syncedTo even if track addition fails; auto-create skips playlists that originated from the target provider
- Fixed Apple Music playlist deletion silently failing — switched to the correct DELETE endpoint with automatic token refresh on 401
- Fixed Apple Music duplicate deduplication using unsupported DELETE API — falls back to clearing tracks and renaming when DELETE returns 401
- Fixed white screen on some Electron versions caused by restrictive permission whitelist — switched to allow-all for non-dangerous permissions
- Fixed missing Spotify OAuth scopes — `user-read-currently-playing`, `playlist-read-private`, and `playlist-read-collaborative` were declared but never requested during auth
- Fixed silent store failures for `cache_mbid_mapper`, `saved_volume`, and `preferred_spotify_device_id` — added to `ALLOWED_STORE_KEYS` whitelist

---

# Parachord v0.9.0-beta.5

**Release date:** 2026-03-25

---

## ListenBrainz MBID Mapper Integration

Integrated the ListenBrainz MBID Mapper v2.0 to resolve track metadata to MusicBrainz IDs in ~4ms, replacing many slow, rate-limited MusicBrainz API searches.

- **Parallel enrichment during playback** — mapper fires alongside resolver searches in `handlePlay`, enriching tracks with `mbid`, `artistMbids`, and `releaseMbid`
- **Canonical name fallback** — when all resolvers fail, the mapper's corrected artist/track names retry resolution (confidence >= 0.7)
- **Artist page speedup** — `getArtistMbidFromMapperCache()` shortcuts the MB artist search (~0ms vs ~500ms)
- **Fresh Drops speedup** — mapper cache checked before rate-limited MB artist search, saving ~1100ms per cache hit across 50 artists
- **Background batch enrichment** — queue additions, playlist loads (XSPF, ListenBrainz, direct), and user-interacted content are enriched in the background
- **Scrobbler enrichment** — ListenBrainz sends `recording_mbid`, `artist_mbids`, `release_mbid` in `additional_info`; Last.fm/Libre.fm sends `mbid` parameter
- **Local files artwork** — local files without embedded album art now fetch artwork via MBID from the Cover Art Archive
- **90-day persistent cache** — results (including misses) cached and persisted via `electron.store`

## Spotify Device Picker

- **Multi-device dialog** — when multiple inactive Spotify devices are detected, a picker dialog lets you choose which one to play on instead of auto-selecting
- **Preferred device memory** — your last-picked device is remembered and auto-selected in future sessions
- **Volume safety** — if the selected device's volume is lower than the app's internal volume, Parachord adopts the device volume to prevent loud surprises

## Bug Fixes

- Fixed unsafe 70% default volume — lowered to 30%, persisted across restarts, and respects device volume on Spotify Connect transfer
- Fixed Spotify playlist import/sync failing with 403 for users with stale tokens missing required scopes
- Fixed native MusicKit auth on macOS — now prefers native auth to avoid passkey stall in the web flow

## UI Improvements

- Fixed album and friends grid cards floating to center — added `alignContent: start` to pack cards to the top

---

# Parachord v0.9.0-beta.4

**Release date:** 2026-03-15

---

## Bidirectional Playlist & Collection Sync

Sync your local playlists to Spotify and Apple Music — playlists you create in Parachord can now be pushed to your streaming services.

- **Push playlists to streaming services** — local playlists sync to Spotify and Apple Music, with track resolution handled automatically
- **Bidirectional collection sync** — tracks and albums you save locally are pushed to your Spotify/Apple Music library
- **Sync status UI** — shows sync progress with a status indicator on synced playlists
- **Local-only toggle** — mark playlists as "local only" to keep them private and exclude them from sync
- **Remote deletion prompt** — when a synced playlist is deleted on the remote side, you're prompted before it gets re-created
- **Background sync** — local playlists are automatically created and pushed during background sync, not just manual sync

## Playlist Import via Drag & Drop

- **Drag & drop import** — drag a Spotify or Apple Music playlist URL onto the sidebar or Playlists tab to import it instantly
- **Playbar drop zone** — drop a URL on the playbar to add tracks to your queue
- **Apple Music playlist import** — now uses the MusicKit API for richer metadata (artwork, track details)

## Widevine CDM Auto-Detection (Linux/Windows)

On Linux, Parachord now automatically finds the Widevine CDM from installed Chromium-based browsers so MusicKit JS can play full Apple Music tracks instead of 30-second previews.

- **Auto-detection** — searches Chrome, Edge, Brave, Vivaldi, Opera, and Dia for installed Widevine CDM
- **Zero configuration** — if you have any Chromium-based browser installed, full Apple Music playback via MusicKit JS just works on Linux
- **macOS unaffected** — native MusicKit continues to handle playback on Mac

## Raycast Extension

- **Published to the Raycast Store** — control Parachord playback, search your library, and start collection radio from Raycast

## Improvements

- Charts now refresh periodically and playlists reload after background sync
- Queue drawer has better contrast in dark mode
- Queue badge color updated to match the app accent palette
- Concert location modal restyled to match the design system
- Geolocation button in concerts is more visually distinct
- Playlist edit mode now styles correctly in dark mode
- Browser extension install buttons show official Chrome and Firefox logos

## Bug Fixes

- Fixed Apple Music sync creating duplicate playlists on every sync
- Fixed synced playlists showing 0 tracks after a failed sync recovery
- Fixed crash when sync skips certain data types
- Fixed Apple Music repeated authorization prompts and auto-play not advancing to the next track
- Fixed auto-updater installing the Intel build on Apple Silicon Macs
- Fixed Spotify 401 errors during playback by adding automatic token refresh
- Fixed Spotify search 400 errors from unquoted field values in search queries
- Fixed Spotify playlist import 403 by requiring re-auth for legacy tokens missing scopes
- Fixed wrong artist appearing on artist pages due to loose MusicBrainz matching; added name validation at every fallback level
- Fixed back navigation loading a blank page after app relaunch
- Fixed concert geo filter to correctly match on city names
- Fixed Critical Darlings RSS feed not showing new entries; added periodic re-fetching
- Fixed Ticketmaster plugin not showing under Concerts category filter
- Fixed protocol volume handler using wrong scale (0–1 instead of 0–100)

---

# Parachord v0.9.0-beta.1

**Release date:** 2026-03-09

---

## Dark Mode & Theming Engine

Full dark mode support with a comprehensive design token system. Every surface, text color, border, shadow, and accent in the app now uses CSS custom properties — no more hardcoded hex values.

- **Dark mode toggle** — choose Light, Dark, or System in Settings; follows your OS preference by default
- **Flash-free startup** — the main process pre-applies the `dark` class before the window is shown, so there is no flash of light mode on launch
- **Design tokens** — 100+ CSS custom properties (`--bg-primary`, `--text-secondary`, `--accent-primary`, `--card-shadow`, etc.) defined in `:root` with `.dark` overrides
- **365+ hardcoded colors converted** — every inline `#hex` and `rgb()` value across cards, tooltips, modals, filter bars, inputs, scrollbars, and skeletons now references design tokens
- **System theme listener** — `nativeTheme.on('updated')` in the main process notifies the renderer when the OS switches between light and dark
- **Theme-aware focus rings** — all `focus-visible` outlines use `--accent-primary` with rounded corners
- **Shimmer and skeleton classes** — new `shimmer-light` and `shimmer-strong` utility classes replace per-element gradient definitions
- **Always-dark surfaces** — the player bar, queue drawer, and AI panels retain their dark appearance in both modes via dedicated `--surface-dark-*` tokens

## Concerts — Live Music Discovery

A brand-new Concerts page aggregates upcoming shows from multiple ticketing services, filtered by your location and listening history.

- **Four concert data sources** — new Bandsintown, Songkick, SeatGeek, and Ticketmaster plugins (`.axe` files) provide concert listings
- **AI concert disclaimer** — when AI-sourced concert results are present, a disclaimer badge flags them as potentially hallucinated
- **Location-aware filtering** — IP-based geolocation with multiple fallback services, plus a location autocomplete search dialog with configurable radius (miles)
- **Improved geo filtering** — text-based location matching now falls back to city-portion matching; geo filter is always applied alongside radius filtering to prevent false positives
- **Restyled location modal** — the concert location picker modal now matches the app design system
- **On Tour indicator** — a purple dot next to the now-playing artist links directly to the On Tour tab when nearby concerts exist; hovering shows a tooltip
- **Artist page On Tour tab** — artist detail pages show an "On Tour" tab with that artist's upcoming concerts, with ticket links and loading skeletons; the tab animates in smoothly via max-width/opacity transitions
- **Concert row design** — large artist images, 3-column layout (date, image, venue/reason), ticket buttons with flyout menus linking to each service
- **Lineup and opener matching** — concerts are matched against your library by headliner, opener, and lineup members; tribute/cover band false positives are filtered out
- **Persistent cache** — concert results are cached for 24 hours and survive app restarts; `cache_concerts` added to the store key whitelist

## Fresh Drops — Reliability Improvements

- **Fixed stale cache loop** — `lastFullScan` is now tracked separately from `timestamp`; incremental refreshes no longer reset the full-scan clock, preventing an infinite refresh loop
- **Shuffled artist sources** — collection, library, and history artists are shuffled and interleaved in round-robin so every refresh discovers releases from different artists
- **Full re-scan after 24 hours** — when the last full scan is over 24 hours old, a complete re-scan runs instead of an incremental check
- **Fixed duplicate releases** — Fresh Drops no longer shows the same releases repeatedly
- **Pill-style filter buttons** — replaced the filter dropdown with pill-style buttons; EP (purple), Single (pink), and Album (blue) colors are consistent between filter pills, text badges, and overlay badges

## Performance

- **Batch IPC on startup** — all `store.get()` calls during initialization are batched into a single `store-get-batch` IPC roundtrip, eliminating dozens of sequential Electron IPC calls and significantly reducing cold-start time
- **Background concert pre-loading** — concert data is fetched in the background after initial load, without blocking the UI

## UI & UX Polish

- **Search tab** — font size and icon size now match other sidebar tabs; subtle active-state indicator added
- **Filter pills** — consistent focus styling, rounded corners on focus-visible rings, standardized chip sizing across concerts and other filter bars; focus-within highlight on pill containers
- **Artist cards** — collection and search artist cards now match album card styling with visible borders at rest and theme-aware colors
- **Sticky album/playlist columns** — left column (art, metadata) stays fixed while the track list scrolls independently
- **Sidebar friends** — fixed layout shift when friends go on-air/off-air by using fixed-height entries
- **Biography panel** — responsive width (25%) instead of fixed pixel widths
- **Artist header tabs** — stronger text shadow for better contrast on bright album art backgrounds
- **Sidebar tab colors** — brightened teal accent; highlight colors match page headers; fixed hover overflow and spin direction
- **Queue drawer contrast** — improved queue drawer readability in dark mode
- **Geolocation button** — restyled to look more clearly interactive
- **Tooltip contrast** — dark mode tooltips use a lighter background for better readability; player bar tooltips stay dark in both modes
- **Playlist share button** — increased spacing above the Share button on playlist view
- **Refresh icon** — fixed spin direction to rotate clockwise; player bar skeleton shimmer now animates correctly
- **Close button** — capitalization fix ("Close" instead of "close"); uses theme-aware styling in Search header
- **Artist discography navigation** — BACK button no longer skips the artist discography when closing a release; it returns to the release list first
- **Queue badge** — color updated from emerald to accent purple for visual consistency
- **Artist fallback view** — navigates to home instead of library when artist data is missing

## Spotify API Resilience

- **Retry on 502/503/504** — both `spotifyRequest` and `spotifyFetch` now retry transient server errors with exponential backoff (up to 30 seconds between retries), instead of failing immediately
- **Token refresh during playback** — Spotify 401 errors during playback now trigger an automatic token refresh and retry, preventing mid-session auth failures

## Artist Lookup & Search

- **MusicBrainz match validation** — results are now validated by name similarity (NFD-normalized, punctuation-stripped) instead of blindly trusting the MB score; fetches 5 candidates instead of 1 for better exact-match chances
- **Multi-source fallback** — when MusicBrainz returns no or weak results, enabled resolvers (Spotify, Apple Music/MusicKit, Last.fm, Discogs) are tried in sequence as fallback sources for artist data and albums
- **Fallback name validation** — all four fallback sources validate that the returned artist name actually matches the query using word-level comparison, preventing false matches like "Jack Jose" → "Jerry Joseph And The Jackmormons"
- **Cache name validation** — cached artist data is checked against the search term before serving, preventing stale wrong-artist entries from persisting
- **Search supplementing** — when MusicBrainz returns fewer than 3 results for artists, albums, or tracks, active resolvers (Spotify, Apple Music) supplement with deduplicated results

## Browser Extension

- **Published to stores** — the browser extension is now available on the Chrome Web Store and Firefox Add-ons; the in-app info modal links directly to the store listings instead of showing manual install instructions
- **Official browser logos** — store buttons use the official Chrome and Firefox logos

## Raycast Extension

- **Store publishing prep** — the Raycast extension is ready for the Raycast Store: added `.eslintrc.json` (extending `@raycast`), CHANGELOG.md, Prettier formatting, and correct author metadata
- **Dependency security** — upgraded `@raycast/eslint-config` to v2 to resolve all npm audit vulnerabilities
- **Sync workflow fixes** — dotfiles (e.g. `.eslintrc.json`) are now included in repo sync; change detection stages files before diffing to catch new files

## Plugin Marketplace

- **New concert plugins** — Bandsintown, Songkick, SeatGeek, and Ticketmaster added to the marketplace manifest with icons, descriptions, and download URLs
- **New `concerts` category** — added to the marketplace category list

## Documentation

- **Design system documentation** — comprehensive documentation of the design token system and theming architecture
- **Harmonix → Parachord cleanup** — removed outdated docs and fixed remaining references to the old project name
- **TypeScript migration plan** — comprehensive plan for migrating the JavaScript codebase to TypeScript
- **YouTube Music sync design** — design document for YouTube Music library sync using Google Data Portability API
- **Listening history import** — issue draft for cross-service listening history import
- **YouTube Music library import** — issue draft for YouTube Music library import feature
- **Bulk export research** — appendices covering Spotify extended streaming history and Apple Music bulk export
- **UI consistency audit** — remaining implementation plan for UI consistency work

## Bug Fixes

- Fixed Artist Suggestions card not loading discography on click
- Fixed playlist resolution stopping when navigating back
- Fixed shimmer animation not playing on resolver icon skeletons (switched from `background` shorthand to `background-image`)
- Fixed concert cache not bypassing when clicking the nav button
- Fixed geoIP location lookup failing by adding multiple fallback services
- Fixed dark mode styling inconsistencies across filter bars and modals
- Fixed concert false positives from tribute and cover bands leaking through the location filter
- Fixed concert refresh not clearing stale cache properly
- Fixed friend activity music note invisible in dark mode (was using `--border-default`)
- Fixed modal button/icon colors washed out in dark mode (switched to vivid purple)
- Fixed album breadcrumb not respecting dark mode
- Fixed back navigation loading empty page after app relaunch (missing view history entry + unguarded data-dependent views)
- Fixed `musicKitWeb` ReferenceError in search supplement code (must use `window.getMusicKitWeb()`)
- Fixed wrong artist match from MusicBrainz (e.g. "Jack Jose" → "José José") by validating name similarity instead of trusting MB score
- Fixed crash in `fetchArtistData` when cached artist name didn't match (undeclared `currentResolverHash` variable)
- Fixed bad MusicBrainz matches persisting in cache across searches
- Fixed protocol volume handler using wrong scale (0–1 instead of 0–100)
- Fixed Ticketmaster plugin not showing under Concerts category filter
- Fixed stale concert list render by keying on location state

---

# Parachord v0.8.0-alpha.12 (last alpha)

**Release date:** 2026-03-03

---

*See git log for alpha.12 and earlier changes.*

---

<details>
<summary>v0.8.0-alpha.2 and earlier</summary>

# Parachord v0.8.0-alpha.2

**Release date:** 2026-02-25

---

## Browser Extension v0.3.0 — Chrome & Firefox

The browser extension no longer uses WebSocket to talk to the desktop app. Communication now goes through Chrome's native messaging API — a secure, local-only channel verified by the browser.

- **Native messaging** — new relay host bridges Chrome's stdin/stdout protocol to the desktop app over a local IPC socket (Unix socket on macOS/Linux, named pipe on Windows)
- **Auto-installer** — registers the host manifest for Chrome, Chromium, Edge, Brave, and Firefox on macOS, Linux, and Windows
- **Firefox support** — packaging script produces both Chrome and Firefox zips; native messaging installer registers for both browser families
- **Spotify URL lookup** — the Spotify resolver now handles `open.spotify.com` and `spotify:` URIs directly (tracks, albums, playlists), so link interception actually delivers tracks to the queue
- **Link intercept fixes** — intercepted tabs only close when the URL is delivered to the desktop app; handles Chrome MV3 service worker restarts gracefully
- **Chrome Web Store packaging** — `npm run package:extension` validates the manifest and produces store-ready zips
- **Store listings** — Chrome Web Store and Firefox Add-ons store descriptions added
- **Privacy policy** — comprehensive policy covering the desktop app and extension

## Smart Links — Large Embed

- **`?size=large` embed** — 600px-wide player with album art (or playlist mosaic), Play All button, streaming service icons, and the complete tracklist with per-track durations and service badges
- **oEmbed support** — `?size=large` returns correct iframe dimensions (dynamic height based on track count)
- **Favicon** — all go.parachord.com pages now have favicon.ico, icon.svg, and apple-touch-icon

## Universal Mac Build

The macOS build was producing arm64-only binaries, causing "not compatible" errors on Intel Macs.

- **Universal binary** — DMG and zip now contain both Intel and Apple Silicon slices
- **MusicKit helper** — Swift build updated to compile for both `arm64` and `x86_64`
- **CI workflow** — now passes `--universal` to electron-builder
- **x64ArchFiles** — tells `@electron/universal` how to merge native `.node` modules
- **Bundle cleanup** — excluded `native/` source directory that was confusing the universal merge

## Spotify Sync — Pre-resolved Sources

- **Synced tracks skip re-resolution** — tracks from Spotify library sync now carry their Spotify source data, so the resolution system skips redundant Search API calls
- **Token refresh retry** — Spotify API calls that fail with HTTP 400 now automatically refresh the token and retry

## Fresh Drops Reliability

- **Cache persistence fixed** — Fresh Drops now correctly survives app restarts (fixed falsy-timestamp sentinel, cache ref overwrite during rebuild, and missing store key whitelist entries)
- **Faster loading** — releases stream in more quickly with a visible loading indicator
- **"Coming" badge** — upcoming releases are highlighted with a "Coming" prefix
- **10s fetch timeout** — MusicBrainz calls now have a timeout to prevent indefinite hangs

## Bug Fixes

- Fixed queue not restoring on restart due to a race condition with resolver settings initialization
- Fixed Spotify synced tracks not resolving (missing source data)
- Fixed "Play Playlist Next" incorrectly creating a library playlist
- Fixed AI Suggestions and New Releases caches silently failing to persist (missing `ALLOWED_STORE_KEYS` entries)
- Replaced text "Refresh" link with spinning refresh icon on AI Suggestions
- Added favicon to go.parachord.com share pages

---

# Parachord v0.8.0-alpha.1

**Release date:** 2026-02-24

---

## AI-Powered Suggestions

The Home tab now features personalized album and artist suggestions powered by your configured AI service (OpenAI or Gemini).

- **Album Suggestions** — 5 AI-recommended studio albums, validated against MusicBrainz to ensure they're real, full-length releases
- **Artist Suggestions** — 5 AI-recommended artists with one-line explanations of why they fit your taste
- **Progressive streaming** — suggestions appear one by one as they validate, with skeleton placeholders for remaining slots
- **Hover actions** — play or queue an album/artist's top tracks directly from the suggestion card
- **Variety on refresh** — 10 rotating variety themes (hidden gems, different decades, global scenes, genre-crossing, etc.) steer each batch in a different direction, and previously suggested items are excluded
- **Expanded listening context** — the AI prompt now draws from your full listening history across all time periods (weekly, monthly, 6-month, all-time), top tracks, and artists/albums extracted from saved songs in your Collection
- **Persistent suggestions** — cached between sessions so suggestions appear instantly on launch, with fresh ones loading in the background

## Fresh Drops

A new section on the Home tab showing recent album releases from artists you listen to.

- **Automatic discovery** — pulls new releases from all your connected artist sources (Collection, listening history, scrobbling services)
- **Incremental refresh** — new albums stream in as they're found; stale broadcasts are filtered out
- **Hover actions and context menus** — play, queue, or share albums directly from the card
- **Instant on launch** — cached between sessions with skeleton loading states

## Album & Playlist Smart Links

Share any album or playlist as a web link that works across streaming services.

- **Album smart links** — service icon row (Spotify, Apple Music, YouTube, etc.) with album-level URLs, full tracklist with per-track play buttons when Parachord is connected
- **Playlist smart links** — 2x2 album art mosaic cover, creator attribution, per-track playback, and `.xspf` download for portable playlist export
- **Server-side enrichment** — missing service URLs are resolved server-side so links show maximum coverage
- **Share button** — added to album and playlist detail pages with a styled flyout menu
- **Context menus** — smart link and share options available on album cards, album page art, playlist pages, Home playlist cards, top albums in history, and friend activity albums

## Embeddable "Send to Parachord" Button

Third-party websites can embed a button that sends playlists directly into Parachord.

- **Three-tier delivery** — WebSocket (instant), HTTP POST fallback, and `parachord://` protocol handler as last resort
- **Hosted on Cloudflare Pages** — `button.js` is CDN-delivered for easy integration
- **HTTPS-compatible** — WebSocket connection upgraded for secure pages; HTTP fetch fallback when WebSocket is blocked

## Listen Along

- **Graceful disconnect** — when a friend goes offline, the current song now finishes playing before the listen-along session ends

## Home Tab Layout

- **Weekly Jams and Weekly Exploration** separated into distinct side-by-side columns
- **Collection section header** added above the stats grid
- **Album art tooltip** now shows both click and drag-to-playlist actions

## Bug Fixes

- Fixed stale closure bug causing resolvers to never execute after settings changes
- Fixed album smart links sometimes returning 0 tracks due to a race condition
- Fixed album-level enrichment matching against track name instead of album name
- Fixed AI recommendations not loading due to race condition with plugin initialization
- Fixed double-encoded HTML entities in Critics Picks descriptions
- Fixed suggestion tooltips clipped by scroll container overflow
- Fixed missing previous weeks in Weekly Jams/Exploration playlists
- Fixed gray screen crash when queuing tracks from certain views
- Fixed multiple TDZ (temporal dead zone) crashes in collection tab and album track fetching
- Fixed collection sidebar showing empty when synced data exists on other tabs
- Fixed cached suggestions not appearing on launch
- Fixed album page crash when Share props were missing
- Fixed WebSocket connection failures from HTTPS-served embed pages
- Fixed Fresh Drops header layout bouncing with few albums
- Fixed New Releases not including all artist sources fairly
- Album art fallback now uses enabled resolvers instead of hardcoded iTunes API

---

<details>
<summary>v0.7.0-alpha.15 and earlier</summary>

## v0.7.0-alpha.5

**Release date:** 2026-02-17

### Resolution Performance

- **Incremental resolver results** — results appear in the UI as they're found
- **Parallel album resolution** — all tracks in an album resolve concurrently
- **Bandcamp pre-resolution** — embedded player pre-resolves track IDs for faster playback

### Apple Music Improvements

- Switched to native MusicKit catalog API with iTunes Search fallback
- Album-aware caching to prevent cross-album mismatches
- Fixed auth failing when Music.app is not running on macOS

### Resolver Fixes

- Track resolution order — pending tracks get promoted when navigated to
- Fixed resolvers with no match being re-queried endlessly
- Fixed sequential playlist re-resolution when resolver settings change

### Sync Safety

- Mass-removal safeguard — bulk deletions are detected and blocked

### UI & Playback Fixes

- Fixed black screen and "Render frame was disposed" error
- Fixed playbar showing wrong album art after reporting a bad match

</details>

---

**Full changelog:** `git log v0.8.0-alpha.1..v0.8.0-alpha.2`

</details>

---

**Full changelog:** `git log v0.8.0-alpha.12..v0.9.0-beta.1`
