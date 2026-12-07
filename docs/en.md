# Kicéo Vannes

## Overview

This integration brings the **Kicéo network** into Gladys: the buses of Golfe du Morbihan - Vannes agglomération. It gives the **next departures, corrected in real time, with their delay**, at the stops you choose (three in the form, up to 10 more with a button), filtered by line and direction. Each stop becomes a device to show on a dashboard and to use in scenes.

The data come from the **official open data of Kicéo** (published by Transdev GMVA Mobilités) under the Licence Ouverte 2.0 (Etalab): no account and no key to create. The **timetable** (GTFS) is asked again once a day, downloaded only when it changed, and kept by the integration. The **real time** (GTFS-RT) of the whole network is read in **one request for every followed stop**, every minute by default (every 10 minutes while no stop announces anything in the next half hour, at night).

Kicéo gives the **estimated time of its buses under way**: those departures have their estimated time and their delay. The others — a bus that has not left its terminus yet — are the **timetable**, marked "(timetable)". **Cancelled trips** and **stops not served** (diversions, announced for the whole day) are shown; a bus already gone is no longer announced, even when it was early.

Kicéo publishes a traffic feed in its open data, but it has **never held a message**: the integration therefore shows none. The disruption messages stay on [kiceo.fr](https://www.kiceo.fr/).

This is a **cloud** integration: it contacts `data.gouv.fr` (timetable) and `proxy.transport.data.gouv.fr` (real time) only. Nothing else leaves your network.

## Requirements

- Gladys Assistant 5.3.0 or later.
- Nothing else: the open data of Kicéo need no account.

## Configuration

| Field                    | What to enter                                                                                          |
| ------------------------ | ------------------------------------------------------------------------------------------------------ |
| Stop 1, 2, 3             | The name of the stop as written on it ("République", "Gare SNCF Sud") or the id of a platform ("603"). |
| Line                     | Only this line: "1" to "12", "6a", "D1", "20", "TRM". Empty: every line of the stop.                   |
| Direction                | Only the destinations holding these words: "Kersec", "Clinique \| Cliscouët". Empty: both ways.        |
| Reading of the real time | Every 30 seconds, every minute, every 2 minutes or every 5 minutes.                                    |
| Language of the texts    | Names of the devices, summaries and outputs of the scenes. Stop names and destinations stay in French. |

A stop gathers the platforms of one name in one place: "République" gives the buses of every line and both directions. A name in two villages makes two stops ("Le Moustoir", "La Lande"…): their lines tell them apart. The **Find a stop** button gives the stops holding a few words, with the ids of their platforms and their lines ("Le Port [585, 586, 587, 588] → 1, 2, 5, 11"). A few words are enough when one stop only holds them. **Test the connection** asks for the timetable again and reads each stop at once.

A line is written as on the bus: "1" to "12", "6a" and "6b", "TRM" (Terminéo), "D1" to "D4" and "DS - A", "DS - B" (Sundays), "20" to "30", the regional lines "602" to "611" and the school lines ("S101_L25"…). Stops served **on booking** are never announced as departures.

More stops than the three of the form (home, work, school…): **Add a stop** takes the same three fields — stop, line, direction — and follows up to 10 more stops. **List the stops** shows every followed stop, numbered; **Remove a stop** takes that number (or the name). The added stops are kept in the configuration of Gladys, so in its backups.

## Usage

### Devices

In the **Discover** tab, create the devices you want: **Kicéo \<stop\>**, with the next departure as text ("2 → Kersec · 3 min (+1 min late)"), the wait of the next departure and of the following one (minutes), and the delay of the next one (minutes, published only when it is followed in real time).

At night, with no departure in the next three hours, the device gives the first departure of the morning.

### Dashboard widget

![The Kicéo departures widget at République (generated illustration, not a screenshot)](https://raw.githubusercontent.com/William-De71/gladys-kiceo-vannes/main/docs/assets/widgets.en.png)

**Vannes departures**: the next departures of a stop, compact. One row per line and destination, with its next two departures, each with its unit ("2 min · 17 min"; the time beyond an hour of wait: "23:55 · 00:05"). A departure of another day gives its day ("tomorrow 06:30") and is then shown alone. The trips cancelled within the hour and the stops not served are shown ("7 min · cancelled 18:58 · 22 min") and turn the row orange, like a delay of 5 minutes or more. When a row is too long, the departure after the next goes first, then the cancellations: the next departure always stays. The **Routes shown** setting sets the number of rows. Pick a followed stop, or type any stop (and a line) in the settings of the widget. With **Several stops**, one widget shows several stop devices: those of one stop are gathered under its name; for different stops, each stop opens with a row of its name.

### Scenes

Triggers, once per change (the first reading is only a baseline):

- **Kicéo: departure soon**: a departure of a followed stop leaves in 2, 3, 5, 10, 15 or 20 minutes, counted on its real-time estimate.
- **Kicéo: departure cancelled**: a trip of the next hour at a followed stop is cancelled, or does not serve the stop (diversion).

Each gives a ready-made sentence, `{{triggerEvent.data.summary}}`, and its values (line, destination, time, delay…). The action **Kicéo: next departures** returns the same kind of values, to put in a message or test in a condition.

Examples:

- When the 2 towards Kersec leaves République in 10 minutes → turn the hall lamp green.
- When a departure of your stop is cancelled → send the summary to your phone before you leave.
- Every weekday at 7:30 → read the next departures of your stop and have the kitchen speaker announce them.

### Transport

Cloud only: the data come from the internet. The timetable once a day, the real time of the whole network in one request.

## Troubleshooting

- **"Unknown or ambiguous"**: use **Find a stop**, then copy the exact name or a platform id; for a line, its name as on the bus ("1", "6a", "D1", "20").
- **"(timetable)" after a departure**: the bus is not under way yet (Kicéo follows the buses once they have left their terminus); the time is the timetable.
- **No departure in the direction typed**: the destinations are the last stops of the trips ("Kersec", "Clinique Océane", "P+R Ouest", "Cliscouët"); empty the direction to see them all.
- **No traffic messages**: Kicéo publishes none in its open data; see kiceo.fr.
- **"The open data of Kicéo do not answer"**: the integration tries again at each reading; meanwhile, the departures come from the timetable kept.
- **To report a problem**: press **Diagnostic**, then copy the lines starting with "Kicéo diagnostic" from the Logs tab into a GitHub issue or a reply on the forum, with the versions of Gladys and of the integration.
