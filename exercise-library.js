'use strict';
// Built-in exercise library for the workout logger. type: 'strength' (weight x reps) or 'cardio' (time / distance).
const S = 'strength', C = 'cardio';
const LIB = [
  // chest
  ['Barbell Bench Press', 'Chest', S], ['Incline Barbell Bench Press', 'Chest', S], ['Dumbbell Bench Press', 'Chest', S],
  ['Incline DB Press', 'Chest', S], ['Machine Chest Press', 'Chest', S], ['Cable Fly', 'Chest', S], ['Dumbbell Fly', 'Chest', S],
  ['Push-Up', 'Chest', S], ['Dip', 'Chest', S],
  // back
  ['Deadlift', 'Back', S], ['Trap Bar Deadlift', 'Back', S], ['Pull-Up', 'Back', S], ['Weighted Pull-Up', 'Back', S], ['Chin-Up', 'Back', S],
  ['Lat Pulldown', 'Back', S], ['Barbell Row', 'Back', S], ['Dumbbell Row', 'Back', S], ['Chest-Supported Row', 'Back', S],
  ['Seated Cable Row', 'Back', S], ['T-Bar Row', 'Back', S], ['Face Pull', 'Back', S], ['Back Extension', 'Back', S],
  // shoulders
  ['Overhead Press', 'Shoulders', S], ['Seated DB Shoulder Press', 'Shoulders', S], ['Arnold Press', 'Shoulders', S],
  ['Lateral Raise', 'Shoulders', S], ['Cable Lateral Raise', 'Shoulders', S], ['Rear Delt Fly', 'Shoulders', S], ['Shrug', 'Shoulders', S],
  // legs
  ['Back Squat', 'Legs', S], ['Front Squat', 'Legs', S], ['Goblet Squat', 'Legs', S], ['Hack Squat', 'Legs', S], ['Leg Press', 'Legs', S],
  ['Romanian Deadlift', 'Legs', S], ['Bulgarian Split Squat', 'Legs', S], ['Walking Lunge', 'Legs', S], ['Step-Up', 'Legs', S],
  ['Leg Extension', 'Legs', S], ['Leg Curl', 'Legs', S], ['Hip Thrust', 'Legs', S], ['Glute Bridge', 'Legs', S],
  ['Standing Calf Raise', 'Legs', S], ['Seated Calf Raise', 'Legs', S],
  // arms
  ['Barbell Curl', 'Arms', S], ['Dumbbell Curl', 'Arms', S], ['Hammer Curl', 'Arms', S], ['Cable Curl', 'Arms', S], ['Preacher Curl', 'Arms', S],
  ['Rope Pushdown', 'Arms', S], ['Skull Crusher', 'Arms', S], ['Overhead Triceps Extension', 'Arms', S], ['Close-Grip Bench Press', 'Arms', S],
  // core
  ['Plank', 'Core', C], ['Hanging Knee Raise', 'Core', S], ['Hanging Leg Raise', 'Core', S], ['Cable Crunch', 'Core', S],
  ['Ab Wheel Rollout', 'Core', S], ['Russian Twist', 'Core', S], ['Dead Bug', 'Core', S], ['Pallof Press', 'Core', S],
  // full body / conditioning
  ['Kettlebell Swing', 'Full Body', S], ['Clean', 'Full Body', S], ['Thruster', 'Full Body', S], ['Farmer Carry', 'Full Body', C],
  ['Burpee', 'Full Body', S], ['Sled Push', 'Full Body', C],
  // cardio
  ['Running', 'Cardio', C], ['Treadmill Run', 'Cardio', C], ['Incline Walk', 'Cardio', C], ['Walking', 'Cardio', C], ['Cycling', 'Cardio', C],
  ['Stationary Bike', 'Cardio', C], ['Assault Bike', 'Cardio', C], ['Rowing Machine', 'Cardio', C], ['Elliptical', 'Cardio', C],
  ['Stair Climber', 'Cardio', C], ['Jump Rope', 'Cardio', C], ['Swimming', 'Cardio', C], ['HIIT Intervals', 'Cardio', C],
].map(([name, category, type]) => ({ name, category, type }));

const BY_NAME = new Map(LIB.map((e) => [e.name.toLowerCase(), e]));
function typeOf(name) {
  const e = BY_NAME.get(String(name || '').toLowerCase());
  return e ? e.type : null;
}
module.exports = { EXERCISE_LIBRARY: LIB, typeOf };
