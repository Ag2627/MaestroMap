import mongoose from "mongoose";

// ------------------
// Mongoose Schema
// ------------------
const userSchema = mongoose.Schema({
  fullname: {
    type: String,
    required: true,
    trim: true
  },
  email: {
    type: String,
    required: true,
    trim: true,
    unique: true,
    lowercase: true
  },
  password: {
    type: String,
    required: [true, "Password is required"],
    minlength: [6, "Password must be at least 6 characters long"]
  },
  isVerified: {
    type: Boolean,
    default: false
  },
  verificationToken: { type: String, select: false }, // Legacy field, cleared on verification or resend.
  verificationTokenHash: { type: String, select: false, index: true },
  verificationTokenExpiresAt: Date
});

const User = mongoose.model("User", userSchema);
export default User;
